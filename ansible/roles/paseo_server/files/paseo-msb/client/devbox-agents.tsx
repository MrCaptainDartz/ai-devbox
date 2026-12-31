import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import {
  addGatewayModelRpc,
  cancelAgyLoginRpc,
  cancelVibeLoginRpc,
  completeAgyLoginRpc,
  DEFAULT_COMPACTION,
  defaultCompactionForContext,
  deleteGatewayModelRpc,
  formatContextWindow,
  getAgentsOverviewRpc,
  getOllamaModelInfoRpc,
  listOllamaCatalogRpc,
  normalizeOllamaCloudModel,
  signOutAgyRpc,
  signOutOllamaRpc,
  signOutVibeRpc,
  startAgyLoginRpc,
  startOllamaSigninRpc,
  startVibeLoginRpc,
  updateGatewayModelRpc,
  validateGatewayAlias,
  validateGatewayApiBase,
  validateGatewayModel,
  type AgentsOverview,
  type GatewayModel,
  type OllamaCatalogModel,
} from "../shared/agents";
import { cardStyle, type Colors, CompactSwitch, errMsg, PillButton, rowCardStyle, TabStateCard, TagPill, textInputStyle } from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

const EMPTY_MODEL_FORM = {
  source: "ollama" as "ollama" | "external",
  alias: "",
  model: "",
  apiBase: "",
  apiKey: "",
  contextWindow: "262144",
  reasoning: true,
  vision: true,
  reserveTokens: String(DEFAULT_COMPACTION.baseReserve),
  keepRecentTokens: String(DEFAULT_COMPACTION.baseKeep),
  compactionTouched: false,
};

const EMPTY_EDIT_FORM = {
  contextWindow: "",
  reasoning: true,
  vision: false,
  reserveTokens: "",
  keepRecentTokens: "",
  apiKey: "",
};

const hostLabel = (url: string) => url.match(/^https?:\/\/([^/]+)/i)?.[1] ?? url;
const isManagedOllama = (m: GatewayModel) => (m.model.startsWith("ollama_chat/") || m.model.startsWith("ollama/")) && !m.apiBase;
const suggestAlias = (name: string) => {
  const base = name.trim().toLowerCase().replace(/:cloud$|-cloud$/i, "").replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return base ? `${base}-cloud`.slice(0, 64) : "";
};

function parseCompaction(reserveRaw: string, keepRaw: string, ctx: number): { reserve: number; keep: number } | string {
  const reserve = Number(reserveRaw.trim());
  const keep = Number(keepRaw.trim());
  if (!Number.isInteger(reserve) || reserve < 0 || reserve >= ctx) {
    return `Reserve tokens must be an integer between 0 and ${ctx - 1}.`;
  }
  if (!Number.isInteger(keep) || keep < 0 || keep >= ctx) {
    return `Keep recent tokens must be an integer between 0 and ${ctx - 1}.`;
  }
  if (reserve + keep >= ctx) {
    return `Reserve + keep recent tokens must be less than context window (${ctx}).`;
  }
  return { reserve, keep };
}

function AccountRow({
  c, compact, icon, title, signedIn, statusLabel, statusColor, extraTag, extraTagColor, subtitle, hasError,
  busy, showReconnect, starting, signingOut, confirmingOut, onSignIn, onAskSignOut, onConfirmSignOut,
}: {
  c: Colors; compact: boolean; icon: string; title: string; signedIn: boolean;
  statusLabel: string; statusColor: string; extraTag?: string; extraTagColor?: string; subtitle: string; hasError?: boolean;
  busy: boolean; showReconnect: boolean; starting: boolean; signingOut: boolean; confirmingOut: boolean;
  onSignIn: () => void; onAskSignOut: () => void; onConfirmSignOut: () => void;
}) {
  return (
    <View style={rowCardStyle(c, compact)}>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Icon name={icon} size={14} color={c.foregroundMuted} />
          <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{title}</Text>
          <TagPill c={c} label={statusLabel} color={statusColor} />
          {extraTag ? <TagPill c={c} label={extraTag} color={extraTagColor} /> : null}
        </View>
        <Text style={{ color: hasError ? c.statusDanger : c.foregroundMuted, fontSize: 12 }} numberOfLines={hasError ? 2 : 1}>{subtitle}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {(!signedIn || showReconnect) ? (
          <PillButton
            c={c}
            label={starting ? "Starting…" : signedIn ? "Reconnect" : "Sign in"}
            variant={signedIn ? "surface" : "primary"}
            size="xs"
            disabled={busy}
            onPress={onSignIn}
          />
        ) : null}
        {signedIn ? (
          <PillButton
            c={c}
            label={confirmingOut ? (signingOut ? "Signing out…" : "Confirm?") : "Sign out"}
            variant={confirmingOut ? "danger" : "outline"}
            size="xs"
            disabled={busy}
            onPress={confirmingOut ? onConfirmSignOut : onAskSignOut}
          />
        ) : null}
      </View>
    </View>
  );
}

function CompactionFields({
  c, compact, reserve, keep, reservePlaceholder, keepPlaceholder, editable, onChangeReserve, onChangeKeep,
}: {
  c: Colors; compact: boolean; reserve: string; keep: string;
  reservePlaceholder: string; keepPlaceholder: string; editable: boolean;
  onChangeReserve: (v: string) => void; onChangeKeep: (v: string) => void;
}) {
  return (
    <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Reserve tokens</Text>
        <TextInput
          value={reserve}
          onChangeText={onChangeReserve}
          placeholder={reservePlaceholder}
          placeholderTextColor={c.foregroundMuted}
          keyboardType="numeric"
          editable={editable}
          style={textInputStyle(c)}
        />
      </View>
      <View style={{ flex: 1, gap: 6 }}>
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Keep recent tokens</Text>
        <TextInput
          value={keep}
          onChangeText={onChangeKeep}
          placeholder={keepPlaceholder}
          placeholderTextColor={c.foregroundMuted}
          keyboardType="numeric"
          editable={editable}
          style={textInputStyle(c)}
        />
      </View>
    </View>
  );
}

function ModalFooter({
  c, error, cancelLabel = "Cancel", submitLabel, submitVariant = "primary",
  busy, submitDisabled, onCancel, onSubmit,
}: {
  c: Colors; error: string | null; cancelLabel?: string; submitLabel?: string;
  submitVariant?: "primary" | "danger" | "surface"; busy?: boolean; submitDisabled?: boolean;
  onCancel: () => void; onSubmit?: () => void;
}) {
  return (
    <>
      {error ? (
        <View style={cardStyle(c, c.statusDanger)}>
          <Text style={{ color: c.statusDanger, fontSize: 12 }}>{error}</Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <PillButton c={c} label={cancelLabel} variant="secondary" size="md" flex disabled={busy} onPress={onCancel} />
        {submitLabel && onSubmit ? (
          <PillButton c={c} label={submitLabel} variant={submitVariant} size="md" flex disabled={busy || submitDisabled} onPress={onSubmit} />
        ) : null}
      </View>
    </>
  );
}

export function DevboxAgentsTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();

  const getOverview = useRpc(getAgentsOverviewRpc);
  const startAgyLogin = useRpc(startAgyLoginRpc);
  const completeAgyLogin = useRpc(completeAgyLoginRpc);
  const cancelAgyLogin = useRpc(cancelAgyLoginRpc);
  const signOutAgy = useRpc(signOutAgyRpc);
  const startVibeLogin = useRpc(startVibeLoginRpc);
  const cancelVibeLogin = useRpc(cancelVibeLoginRpc);
  const signOutVibe = useRpc(signOutVibeRpc);
  const startOllamaSignin = useRpc(startOllamaSigninRpc);
  const signOutOllama = useRpc(signOutOllamaRpc);
  const listOllamaCatalog = useRpc(listOllamaCatalogRpc);
  const getOllamaModelInfo = useRpc(getOllamaModelInfoRpc);
  const addGatewayModel = useRpc(addGatewayModelRpc);
  const deleteGatewayModel = useRpc(deleteGatewayModelRpc);
  const updateGatewayModel = useRpc(updateGatewayModelRpc);

  const overviewKey = ["devbox-agents-overview", host.id] as const;

  const [agyModalUrl, setAgyModalUrl] = useState<string | null>(null);
  const [agyCode, setAgyCode] = useState("");
  const [agyErr, setAgyErr] = useState<string | null>(null);
  const [agySessionDead, setAgySessionDead] = useState(false);

  const [vibeModal, setVibeModal] = useState<{ uri: string; uriComplete: string; code: string } | null>(null);
  const [vibeErr, setVibeErr] = useState<string | null>(null);

  const [ollamaModalUrl, setOllamaModalUrl] = useState<string | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState<"agy" | "vibe" | "ollama" | null>(null);

  const [addModelOpen, setAddModelOpen] = useState(false);
  const [modelForm, setModelForm] = useState(EMPTY_MODEL_FORM);
  const [debouncedOllamaModel, setDebouncedOllamaModel] = useState("");
  const [modelErr, setModelErr] = useState<string | null>(null);

  const [editTarget, setEditTarget] = useState<GatewayModel | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_EDIT_FORM);
  const [editErr, setEditErr] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<GatewayModel | null>(null);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const overviewQuery = useQuery({
    queryKey: overviewKey,
    queryFn: () => getOverview({}),
    staleTime: 10_000,
    refetchInterval: vibeModal ? 3_000 : ollamaModalUrl ? 7_000 : false,
  });
  const overview = overviewQuery.data;
  const compDefaults = overview?.gateway.compactionDefaults ?? DEFAULT_COMPACTION;

  const catalogQuery = useQuery({
    queryKey: ["devbox-ollama-catalog", host.id],
    queryFn: () => listOllamaCatalog({}),
    enabled: addModelOpen && modelForm.source === "ollama" && Boolean(overview?.ollama.enabled),
    staleTime: 10 * 60_000,
    retry: false,
  });

  useEffect(() => {
    if (!addModelOpen || modelForm.source !== "ollama") { setDebouncedOllamaModel(""); return; }
    const norm = normalizeOllamaCloudModel(modelForm.model);
    if (!norm || validateGatewayModel(`ollama_chat/${norm}`)) { setDebouncedOllamaModel(""); return; }
    const t = setTimeout(() => setDebouncedOllamaModel(norm), 350);
    return () => clearTimeout(t);
  }, [addModelOpen, modelForm.source, modelForm.model]);

  const ollamaInfoQuery = useQuery({
    queryKey: ["devbox-ollama-model-info", host.id, debouncedOllamaModel],
    queryFn: () => getOllamaModelInfo({ model: debouncedOllamaModel }),
    enabled: addModelOpen && modelForm.source === "ollama" && Boolean(debouncedOllamaModel),
    staleTime: 10 * 60_000,
    retry: false,
  });

  // Update default compaction tokens when Ollama model context is detected (unless edited manually).
  useEffect(() => {
    if (!addModelOpen || modelForm.source !== "ollama" || !ollamaInfoQuery.data) return;
    const def = defaultCompactionForContext(ollamaInfoQuery.data.contextWindow, compDefaults);
    setModelForm((f) => (f.compactionTouched ? f : { ...f, reserveTokens: String(def.reserve), keepRecentTokens: String(def.keep) }));
  }, [addModelOpen, modelForm.source, ollamaInfoQuery.data, compDefaults]);

  useEffect(() => {
    if (!vibeModal || !overview || overview.mistralVibe.loginPending) return;
    if (overview.mistralVibe.error) {
      setVibeErr(overview.mistralVibe.error);
    } else if (overview.mistralVibe.signedIn && !overview.mistralVibe.expired) {
      setVibeModal(null);
      setVibeErr(null);
      toast.show("Signed in to Mistral Vibe", { variant: "success" });
    }
  }, [vibeModal, overview, toast]);

  useEffect(() => {
    if (!ollamaModalUrl || !overview?.ollama.signedIn) return;
    setOllamaModalUrl(null);
    toast.show(overview.ollama.name ? `Signed in to Ollama Cloud as ${overview.ollama.name}` : "Signed in to Ollama Cloud", { variant: "success" });
  }, [ollamaModalUrl, overview, toast]);

  useEffect(() => {
    if (!confirmSignOut) return;
    const t = setTimeout(() => setConfirmSignOut(null), 5_000);
    return () => clearTimeout(t);
  }, [confirmSignOut]);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: overviewKey });
  const copyWithToast = async (text: string, label: string) => {
    try { await copyText(text); toast.show(`Copied ${label}`, { variant: "success" }); }
    catch (err) { toast.error(errMsg(err)); }
  };
  const openExternal = async (url: string) => {
    if (!/^https:\/\//i.test(url)) { toast.error("Refused non-HTTPS sign-in URL"); return; }
    try { await Linking.openURL(url); } catch { await copyWithToast(url, "sign-in link"); }
  };

  const closeAgyModal = () => {
    setAgyModalUrl(null); setAgyCode(""); setAgyErr(null); setAgySessionDead(false);
    void cancelAgyLogin({}).catch(() => {});
  };
  const closeVibeModal = () => {
    setVibeModal(null); setVibeErr(null);
    void cancelVibeLogin({}).catch(() => {});
  };
  const agyStartMut = useMutation({
    mutationFn: () => startAgyLogin({}),
    onSuccess: ({ url }) => { setAgyModalUrl(url); setAgyCode(""); setAgyErr(null); setAgySessionDead(false); setConfirmSignOut(null); },
    onError: (err) => toast.error(errMsg(err)),
  });
  const agyCompleteMut = useMutation({
    mutationFn: (code: string) => completeAgyLogin({ code }),
    onSuccess: ({ account }) => {
      setAgyModalUrl(null); setAgyCode(""); setAgyErr(null); setAgySessionDead(false);
      toast.show(account ? `Signed in to Antigravity as ${account}` : "Signed in to Antigravity", { variant: "success" });
      invalidate();
    },
    onError: (err) => { setAgySessionDead(true); setAgyErr(errMsg(err)); },
  });
  const agySignOutMut = useMutation({
    mutationFn: () => signOutAgy({}),
    onSuccess: () => { setConfirmSignOut(null); toast.show("Signed out of Antigravity", { variant: "success" }); invalidate(); },
    onError: (err) => toast.error(errMsg(err)),
  });

  const vibeStartMut = useMutation({
    mutationFn: () => startVibeLogin({}),
    onSuccess: (r) => {
      void queryClient.cancelQueries({ queryKey: overviewKey });
      queryClient.setQueryData<AgentsOverview>(overviewKey, (old) =>
        old ? { ...old, mistralVibe: { ...old.mistralVibe, loginPending: true, error: undefined } } : old,
      );
      setVibeModal({ uri: r.verificationUri, uriComplete: r.verificationUriComplete, code: r.userCode });
      setVibeErr(null);
      setConfirmSignOut(null);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const vibeSignOutMut = useMutation({
    mutationFn: () => signOutVibe({}),
    onSuccess: () => { setConfirmSignOut(null); toast.show("Signed out of Mistral Vibe", { variant: "success" }); invalidate(); },
    onError: (err) => toast.error(errMsg(err)),
  });

  const ollamaSigninMut = useMutation({
    mutationFn: (reconnect: boolean) => startOllamaSignin(reconnect ? { reconnect: true } : {}),
    onSuccess: (r) => {
      setConfirmSignOut(null);
      if (r.status === "signed_in") { toast.show(r.name ? `Already signed in as ${r.name}` : "Already signed in", { variant: "success" }); invalidate(); }
      else {
        void queryClient.cancelQueries({ queryKey: overviewKey });
        queryClient.setQueryData<AgentsOverview>(overviewKey, (old) =>
          old ? { ...old, ollama: { ...old.ollama, signedIn: false, name: "", plan: "", error: undefined } } : old,
        );
        setOllamaModalUrl(r.url);
      }
    },
    onError: (err) => { toast.error(errMsg(err)); invalidate(); },
  });
  const ollamaSignOutMut = useMutation({
    mutationFn: () => signOutOllama({}),
    onSuccess: () => { setConfirmSignOut(null); toast.show("Signed out of Ollama Cloud", { variant: "success" }); invalidate(); },
    onError: (err) => toast.error(errMsg(err)),
  });

  const closeAddModel = () => {
    setAddModelOpen(false);
    setModelForm((f) => ({ ...f, apiKey: "" }));
    setDebouncedOllamaModel("");
    setModelErr(null);
  };
  const closeEditModel = () => {
    setEditTarget(null);
    setEditForm(EMPTY_EDIT_FORM);
    setEditErr(null);
  };

  const addModelMut = useMutation({
    mutationFn: addGatewayModel,
    onSuccess: ({ model }) => {
      closeAddModel();
      toast.show(`Added ${model.alias} (Sleep & Wake running Pi workspaces)`, { variant: "success" });
      invalidate();
    },
    onError: (err) => setModelErr(errMsg(err)),
  });
  const deleteModelMut = useMutation({
    mutationFn: (alias: string) => deleteGatewayModel({ alias }),
    onSuccess: ({ deleted }) => {
      setDeleteTarget(null); setDeleteErr(null);
      toast.show(`Deleted ${deleted} (Sleep & Wake running Pi workspaces)`, { variant: "success" });
      invalidate();
    },
    onError: (err) => setDeleteErr(errMsg(err)),
  });
  const updateModelMut = useMutation({
    mutationFn: updateGatewayModel,
    onSuccess: ({ model }) => {
      closeEditModel();
      toast.show(`Updated ${model.alias} (Sleep & Wake running Pi workspaces)`, { variant: "success" });
      invalidate();
    },
    onError: (err) => setEditErr(errMsg(err)),
  });

  const makeInitialForm = (source: "ollama" | "external") => {
    const ctx = source === "ollama" ? 1_048_576 : 262_144;
    const def = defaultCompactionForContext(ctx, compDefaults);
    return {
      ...EMPTY_MODEL_FORM,
      source,
      contextWindow: String(ctx),
      reserveTokens: String(def.reserve),
      keepRecentTokens: String(def.keep),
    };
  };

  const openAddModel = () => {
    setModelForm(makeInitialForm(overview?.ollama.enabled ? "ollama" : "external"));
    setDebouncedOllamaModel("");
    setModelErr(null);
    setAddModelOpen(true);
  };

  const openEditModel = (m: GatewayModel) => {
    setEditTarget(m);
    setEditForm({
      contextWindow: String(m.contextWindow),
      reasoning: m.reasoning,
      vision: m.input.includes("image"),
      reserveTokens: String(m.compactionReserveTokens),
      keepRecentTokens: String(m.compactionKeepRecentTokens),
      apiKey: "",
    });
    setEditErr(null);
  };

  const pickCatalog = (item: OllamaCatalogModel) => {
    setModelForm((f) => ({
      ...f,
      model: item.cloudModel,
      alias: !f.alias.trim() || f.alias === suggestAlias(f.model) ? suggestAlias(item.name) : f.alias,
      compactionTouched: normalizeOllamaCloudModel(f.model) === item.cloudModel ? f.compactionTouched : false,
    }));
    setDebouncedOllamaModel(item.cloudModel);
    setModelErr(null);
  };

  const submitAddModel = () => {
    if (addModelMut.isPending) return;
    const alias = modelForm.alias.trim().toLowerCase();
    const aliasErr = validateGatewayAlias(alias);
    if (aliasErr) { setModelErr(aliasErr); return; }
    let modelVal = modelForm.model.trim();
    let ctx: number;
    if (modelForm.source === "ollama") {
      modelVal = normalizeOllamaCloudModel(modelVal);
      if (!modelVal) { setModelErr("Ollama Cloud model name is required."); return; }
      if (validateGatewayModel(`ollama_chat/${modelVal}`)) { setModelErr("Invalid Ollama model name."); return; }
      ctx = ollamaInfoQuery.data?.model === modelVal ? ollamaInfoQuery.data.contextWindow : 1_048_576;
    } else {
      const mErr = validateGatewayModel(modelVal);
      if (mErr) { setModelErr(mErr); return; }
      const bErr = validateGatewayApiBase(modelForm.apiBase, overview?.gateway.allowedLanBases);
      if (bErr) { setModelErr(bErr); return; }
      if (modelForm.apiKey && (!modelForm.apiKey.trim() || /[\x00-\x1f\x7f]/.test(modelForm.apiKey))) {
        setModelErr("API key must be a single printable line."); return;
      }
      ctx = Number(modelForm.contextWindow.trim());
      if (!Number.isInteger(ctx) || ctx < 1024 || ctx > 10_000_000) {
        setModelErr("Context window must be an integer between 1024 and 10000000."); return;
      }
    }
    const hasOllamaSpecs = modelForm.source === "ollama" && ollamaInfoQuery.data?.model === modelVal;
    const includeCompaction = modelForm.source === "external" || modelForm.compactionTouched || hasOllamaSpecs;
    let comp: { reserve: number; keep: number } | undefined;
    if (includeCompaction) {
      const parsed = parseCompaction(modelForm.reserveTokens, modelForm.keepRecentTokens, ctx);
      if (typeof parsed === "string") { setModelErr(parsed); return; }
      comp = parsed;
    }
    setModelErr(null);
    addModelMut.mutate({
      source: modelForm.source,
      alias,
      model: modelVal,
      ...(comp ? { compactionReserveTokens: comp.reserve, compactionKeepRecentTokens: comp.keep } : {}),
      ...(modelForm.source === "external" ? {
        ...(modelForm.apiBase.trim() ? { apiBase: modelForm.apiBase.trim() } : {}),
        ...(modelForm.apiKey ? { apiKey: modelForm.apiKey } : {}),
        contextWindow: ctx,
        reasoning: modelForm.reasoning,
        vision: modelForm.vision,
      } : {}),
    });
  };

  const submitEditModel = () => {
    if (updateModelMut.isPending || !editTarget) return;
    const managed = isManagedOllama(editTarget);
    let ctx = editTarget.contextWindow;
    if (!managed) {
      ctx = Number(editForm.contextWindow.trim());
      if (!Number.isInteger(ctx) || ctx < 1024 || ctx > 10_000_000) {
        setEditErr("Context window must be an integer between 1024 and 10000000."); return;
      }
      if (editForm.apiKey && (!editForm.apiKey.trim() || /[\x00-\x1f\x7f]/.test(editForm.apiKey))) {
        setEditErr("API key must be a single printable line."); return;
      }
    }
    const comp = parseCompaction(editForm.reserveTokens, editForm.keepRecentTokens, ctx);
    if (typeof comp === "string") { setEditErr(comp); return; }
    setEditErr(null);
    updateModelMut.mutate({
      alias: editTarget.alias,
      compactionReserveTokens: comp.reserve,
      compactionKeepRecentTokens: comp.keep,
      ...(!managed ? {
        contextWindow: ctx,
        reasoning: editForm.reasoning,
        vision: editForm.vision,
        ...(editForm.apiKey ? { apiKey: editForm.apiKey } : {}),
      } : {}),
    });
  };

  const filteredCatalog = useMemo(() => {
    const q = modelForm.model.trim().replace(/^ollama(?:_chat)?\//, "").replace(/:cloud$|-cloud$/i, "").toLowerCase();
    const items = catalogQuery.data?.models ?? [];
    return q ? items.filter((m) => m.name.toLowerCase().includes(q) || m.cloudModel.toLowerCase().includes(q)) : items;
  }, [catalogQuery.data, modelForm.model]);

  const pad = layout.compact ? 14 : 24;
  const authBusy = agyStartMut.isPending || agyCompleteMut.isPending || agySignOutMut.isPending || vibeStartMut.isPending || vibeSignOutMut.isPending || ollamaSigninMut.isPending || ollamaSignOutMut.isPending;
  const gwBusy = addModelMut.isPending || deleteModelMut.isPending || updateModelMut.isPending;
  const scrollPadStyle = { marginHorizontal: -6 };
  const scrollContentStyle = { gap: 12, paddingHorizontal: 6, paddingVertical: 6 };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 22 }}>
        {overviewQuery.isLoading ? (
          <TabStateCard c={c} message="Loading agents and gateway…" />
        ) : overviewQuery.isError || !overview ? (
          <TabStateCard c={c} tone="danger" message={errMsg(overviewQuery.error)} action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void overviewQuery.refetch()} />} />
        ) : (
          <>
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>Accounts</Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                    Agent and Ollama Cloud sessions. Toggle providers in Settings → Providers.
                  </Text>
                </View>
                <PillButton c={c} icon="RefreshCw" variant="outline" accessibilityLabel="Refresh status" disabled={overviewQuery.isFetching} onPress={() => void overviewQuery.refetch()} />
              </View>

              {!overview.antigravity.installed && !overview.mistralVibe.installed && !overview.ollama.enabled ? (
                <TabStateCard c={c} icon="Bot" message="No cloud-authenticated agents or Ollama Cloud enabled." />
              ) : (
                <View style={{ gap: 8 }}>
                  {overview.antigravity.installed ? (
                    <AccountRow
                      c={c} compact={layout.compact} icon="Bot" title="Antigravity"
                      signedIn={overview.antigravity.signedIn}
                      statusLabel={overview.antigravity.signedIn ? "Signed in" : "Not signed in"}
                      statusColor={overview.antigravity.signedIn ? c.statusSuccess : c.foregroundMuted}
                      extraTag={overview.antigravity.signedIn && !overview.antigravity.mirrored ? "Not synced" : undefined}
                      extraTagColor={c.statusWarning}
                      hasError={Boolean(overview.antigravity.error)}
                      subtitle={
                        overview.antigravity.error
                          ?? (overview.antigravity.signedIn
                            ? (overview.antigravity.mirrored
                              ? (overview.antigravity.account || "Mirrored into microVMs")
                              : "Host signed in, not synced to microVMs — click Reconnect")
                            : "Mirrored into microVMs")
                      }
                      busy={authBusy} showReconnect starting={agyStartMut.isPending} signingOut={agySignOutMut.isPending}
                      confirmingOut={confirmSignOut === "agy"}
                      onSignIn={() => agyStartMut.mutate()}
                      onAskSignOut={() => setConfirmSignOut("agy")}
                      onConfirmSignOut={() => agySignOutMut.mutate()}
                    />
                  ) : null}

                  {overview.mistralVibe.installed ? (
                    <AccountRow
                      c={c} compact={layout.compact} icon="Bot" title="Mistral Vibe"
                      signedIn={overview.mistralVibe.signedIn}
                      statusLabel={overview.mistralVibe.signedIn ? (overview.mistralVibe.expired ? "Expired" : "Signed in") : "Not signed in"}
                      statusColor={overview.mistralVibe.signedIn ? (overview.mistralVibe.expired ? c.statusWarning : c.statusSuccess) : c.foregroundMuted}
                      hasError={Boolean(overview.mistralVibe.error)}
                      subtitle={overview.mistralVibe.error ?? "Shared live with microVMs"}
                      busy={authBusy} showReconnect starting={vibeStartMut.isPending} signingOut={vibeSignOutMut.isPending}
                      confirmingOut={confirmSignOut === "vibe"}
                      onSignIn={() => vibeStartMut.mutate()}
                      onAskSignOut={() => setConfirmSignOut("vibe")}
                      onConfirmSignOut={() => vibeSignOutMut.mutate()}
                    />
                  ) : null}

                  {overview.ollama.enabled ? (
                    <AccountRow
                      c={c} compact={layout.compact} icon="Cloud" title="Ollama Cloud"
                      signedIn={overview.ollama.signedIn}
                      statusLabel={overview.ollama.signedIn ? "Signed in" : "Not signed in"}
                      statusColor={overview.ollama.signedIn ? c.statusSuccess : c.foregroundMuted}
                      extraTag={overview.ollama.signedIn && overview.ollama.plan ? overview.ollama.plan : undefined}
                      hasError={Boolean(overview.ollama.error)}
                      subtitle={overview.ollama.error ?? (overview.ollama.signedIn ? (overview.ollama.name || "Connected") : "Sign in to use Ollama Cloud models")}
                      busy={authBusy} showReconnect starting={ollamaSigninMut.isPending} signingOut={ollamaSignOutMut.isPending}
                      confirmingOut={confirmSignOut === "ollama"}
                      onSignIn={() => ollamaSigninMut.mutate(overview.ollama.signedIn)}
                      onAskSignOut={() => setConfirmSignOut("ollama")}
                      onConfirmSignOut={() => ollamaSignOutMut.mutate()}
                    />
                  ) : null}
                </View>
              )}
            </View>

            {overview.gateway.enabled ? (
              <View style={{ gap: 10 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>Gateway / Pi models</Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Models exposed to Pi across microVMs.</Text>
                  </View>
                  <PillButton c={c} icon="Plus" label="Add model" variant="surface" disabled={gwBusy} onPress={openAddModel} />
                </View>

                {overview.gateway.error ? (
                  <TabStateCard c={c} tone="danger" message={overview.gateway.error} action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void overviewQuery.refetch()} />} />
                ) : overview.gateway.models.length === 0 ? (
                  <TabStateCard c={c} icon="Cpu" title="No gateway models configured" message="Add an Ollama Cloud or external model for Pi." action={<PillButton c={c} icon="Plus" label="Add model" variant="surface" onPress={openAddModel} />} />
                ) : (
                  <View style={{ gap: 8 }}>
                    {overview.gateway.models.map((m) => {
                      const isOllama = m.model.startsWith("ollama_chat/") || m.model.startsWith("ollama/");
                      const sourceTag = isOllama
                        ? (m.apiBase ? hostLabel(m.apiBase) : (/(?::|-)cloud$/i.test(m.model) ? "Ollama Cloud" : "Ollama"))
                        : (hostLabel(m.apiBase) || "External");
                      return (
                        <View key={m.alias} style={rowCardStyle(c, layout.compact)}>
                          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <Icon name={isOllama ? "Cloud" : "Server"} size={14} color={c.foregroundMuted} />
                              <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{m.alias}</Text>
                              <TagPill c={c} label={sourceTag} />
                              <TagPill c={c} label={`${formatContextWindow(m.contextWindow)} ctx`} />
                              {m.reasoning ? <TagPill c={c} label="Reasoning" /> : null}
                              {m.input.includes("image") ? <TagPill c={c} label="Vision" /> : null}
                              {m.hasApiKey ? <TagPill c={c} label="API key" color={c.statusSuccess} /> : null}
                            </View>
                            <Text style={{ color: c.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
                              {m.model.replace(/^ollama_chat\//, "")}
                            </Text>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <PillButton c={c} icon="Pencil" label="Edit" variant="surface" size="xs" disabled={gwBusy} onPress={() => openEditModel(m)} />
                            <PillButton c={c} icon="Trash2" variant="outline" accessibilityLabel={`Delete ${m.alias}`} disabled={gwBusy} onPress={() => { setDeleteTarget(m); setDeleteErr(null); }} />
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>

      <Modal
        title="Sign in to Antigravity"
        open={agyModalUrl !== null}
        onOpenChange={(next) => { if (!agyCompleteMut.isPending && !agyStartMut.isPending && !next) closeAgyModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              1. Open the Google sign-in link in your browser.{"\n"}2. Paste the authorization code or callback URL below.
            </Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <PillButton c={c} icon="ExternalLink" label="Open Google sign-in" variant="primary" size="sm" onPress={() => agyModalUrl && void openExternal(agyModalUrl)} />
              <PillButton c={c} icon="Copy" label="Copy link" variant="surface" size="sm" onPress={() => agyModalUrl && void copyWithToast(agyModalUrl, "sign-in link")} />
            </View>
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Authorization code or callback URL</Text>
              <TextInput
                value={agyCode}
                onChangeText={(v) => { setAgyCode(v); if (agyErr) setAgyErr(null); }}
                placeholder="Paste code or callback URL"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none" autoCorrect={false}
                editable={!agySessionDead && !agyCompleteMut.isPending}
                style={textInputStyle(c)}
              />
            </View>
            <ModalFooter
              c={c} error={agyErr}
              submitLabel={agySessionDead ? (agyStartMut.isPending ? "Restarting…" : "Restart sign-in") : (agyCompleteMut.isPending ? "Completing…" : "Complete sign-in")}
              busy={agyCompleteMut.isPending || agyStartMut.isPending}
              submitDisabled={!agySessionDead && !agyCode.trim()}
              onCancel={closeAgyModal}
              onSubmit={() => (agySessionDead ? agyStartMut.mutate() : agyCompleteMut.mutate(agyCode))}
            />
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title="Sign in to Mistral Vibe"
        open={vibeModal !== null}
        onOpenChange={(next) => { if (!next) closeVibeModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Open the Mistral link and confirm this code.{"\n"}This window closes automatically once approved.
            </Text>
            {vibeModal ? (
              <View style={{ ...cardStyle(c), alignItems: "center", gap: 10, paddingVertical: 16 }}>
                <Text selectable style={{ color: c.foreground, fontSize: 22, fontWeight: "700", letterSpacing: 2 }}>{vibeModal.code}</Text>
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                  <PillButton c={c} icon="ExternalLink" label="Open Mistral sign-in" variant="primary" size="sm" onPress={() => void openExternal(vibeModal.uriComplete || vibeModal.uri)} />
                  <PillButton c={c} icon="Copy" label="Copy code" variant="surface" size="sm" onPress={() => void copyWithToast(vibeModal.code, "device code")} />
                  <PillButton c={c} icon="Copy" label="Copy link" variant="outline" size="sm" onPress={() => void copyWithToast(vibeModal.uriComplete || vibeModal.uri, "verification link")} />
                </View>
              </View>
            ) : null}
            {!vibeErr ? <Text style={{ color: c.foregroundMuted, fontSize: 12, textAlign: "center" }}>Waiting for browser approval…</Text> : null}
            <ModalFooter c={c} error={vibeErr} onCancel={closeVibeModal} />
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title="Sign in to Ollama Cloud"
        open={ollamaModalUrl !== null}
        onOpenChange={(next) => { if (!next) { setOllamaModalUrl(null); invalidate(); } }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Open the Ollama link in your browser to link this devbox.{"\n"}This window closes automatically once connected.
            </Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <PillButton c={c} icon="ExternalLink" label="Open Ollama sign-in" variant="primary" size="sm" onPress={() => ollamaModalUrl && void openExternal(ollamaModalUrl)} />
              <PillButton c={c} icon="Copy" label="Copy link" variant="surface" size="sm" onPress={() => ollamaModalUrl && void copyWithToast(ollamaModalUrl, "Ollama sign-in link")} />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Waiting for browser approval…</Text>
            <ModalFooter c={c} error={null} cancelLabel="Close" submitLabel="Check now" submitVariant="surface" onCancel={() => { setOllamaModalUrl(null); invalidate(); }} onSubmit={() => void overviewQuery.refetch()} />
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title="Add model"
        open={addModelOpen}
        onOpenChange={(next) => { if (!addModelMut.isPending && !next) closeAddModel(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <ScrollView style={{ maxHeight: layout.compact ? 400 : 500, ...scrollPadStyle }} contentContainerStyle={scrollContentStyle}>
              {overview?.ollama.enabled ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <PillButton c={c} icon="Cloud" label="Ollama Cloud" variant={modelForm.source === "ollama" ? "primary" : "surface"} size="xs" flex disabled={addModelMut.isPending} onPress={() => { if (modelForm.source !== "ollama") { setModelForm(makeInitialForm("ollama")); setDebouncedOllamaModel(""); } setModelErr(null); }} />
                  <PillButton c={c} icon="Server" label="External" variant={modelForm.source === "external" ? "primary" : "surface"} size="xs" flex disabled={addModelMut.isPending} onPress={() => { if (modelForm.source !== "external") { setModelForm(makeInitialForm("external")); setDebouncedOllamaModel(""); } setModelErr(null); }} />
                </View>
              ) : null}

              {modelForm.source === "ollama" ? (
                <View style={{ gap: 8 }}>
                  <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Ollama Cloud model</Text>
                  <TextInput
                    value={modelForm.model}
                    onChangeText={(v) => { setModelForm((f) => ({ ...f, model: v })); if (modelErr) setModelErr(null); }}
                    placeholder={catalogQuery.isLoading ? "Loading catalog…" : "Search or enter model (e.g. minimax-m3)"}
                    placeholderTextColor={c.foregroundMuted}
                    autoCapitalize="none" autoCorrect={false}
                    editable={!addModelMut.isPending}
                    style={textInputStyle(c)}
                  />
                  {catalogQuery.isError ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>Could not load ollama.com catalog; enter the model name above.</Text>
                  ) : filteredCatalog.length > 0 ? (
                    <View style={{ ...cardStyle(c), padding: 8 }}>
                      <ScrollView style={{ maxHeight: 120 }} contentContainerStyle={{ padding: 2 }} nestedScrollEnabled>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {filteredCatalog.map((item) => {
                            const selected = normalizeOllamaCloudModel(modelForm.model) === item.cloudModel;
                            return (
                              <Pressable
                                key={item.name}
                                disabled={addModelMut.isPending}
                                onPress={() => pickCatalog(item)}
                                style={({ pressed }) => ({
                                  backgroundColor: selected ? c.accent : c.surface2,
                                  borderColor: selected ? c.accent : c.border,
                                  borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4,
                                  opacity: pressed ? 0.8 : 1,
                                })}
                              >
                                <Text style={{ color: selected ? c.accentForeground : c.foreground, fontSize: 11, fontWeight: "500" }}>{item.name}</Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </ScrollView>
                    </View>
                  ) : !catalogQuery.isLoading ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>No matching model in catalog.</Text>
                  ) : null}

                  {debouncedOllamaModel ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {ollamaInfoQuery.isFetching ? (
                        <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>Checking model specs on ollama.com…</Text>
                      ) : ollamaInfoQuery.isError ? (
                        <Text style={{ color: c.statusWarning, fontSize: 11 }}>Could not fetch specs from ollama.com (verify model name).</Text>
                      ) : ollamaInfoQuery.data ? (
                        <>
                          <TagPill c={c} label={`${formatContextWindow(ollamaInfoQuery.data.contextWindow)} context`} />
                          {ollamaInfoQuery.data.reasoning ? <TagPill c={c} label="Reasoning" /> : null}
                          {ollamaInfoQuery.data.vision ? <TagPill c={c} label="Vision" /> : null}
                        </>
                      ) : null}
                    </View>
                  ) : null}

                  <View style={{ gap: 6 }}>
                    <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Alias</Text>
                    <TextInput
                      value={modelForm.alias}
                      onChangeText={(v) => { setModelForm((f) => ({ ...f, alias: v })); if (modelErr) setModelErr(null); }}
                      placeholder="minimax-m3-cloud"
                      placeholderTextColor={c.foregroundMuted}
                      autoCapitalize="none" autoCorrect={false}
                      editable={!addModelMut.isPending}
                      style={textInputStyle(c)}
                    />
                  </View>
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Model</Text>
                    <TextInput
                      value={modelForm.model}
                      onChangeText={(v) => { setModelForm((f) => ({ ...f, model: v })); if (modelErr) setModelErr(null); }}
                      placeholder="openai/gpt-5.4 or litellm_proxy/my-model"
                      placeholderTextColor={c.foregroundMuted}
                      autoCapitalize="none" autoCorrect={false}
                      editable={!addModelMut.isPending}
                      style={textInputStyle(c)}
                    />
                  </View>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>API base URL (optional)</Text>
                    <TextInput
                      value={modelForm.apiBase}
                      onChangeText={(v) => { setModelForm((f) => ({ ...f, apiBase: v })); if (modelErr) setModelErr(null); }}
                      placeholder="https://openrouter.ai/api/v1"
                      placeholderTextColor={c.foregroundMuted}
                      autoCapitalize="none" autoCorrect={false}
                      editable={!addModelMut.isPending}
                      style={textInputStyle(c)}
                    />
                    {(overview?.gateway.allowedLanBases.length ?? 0) > 0 ? (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                        <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>LAN presets:</Text>
                        {overview!.gateway.allowedLanBases.map((base) => (
                          <PillButton key={base} c={c} label={base.replace(/^https?:\/\//i, "")} variant={modelForm.apiBase === base ? "primary" : "surface"} size="xs" disabled={addModelMut.isPending} onPress={() => { setModelForm((f) => ({ ...f, apiBase: base })); if (modelErr) setModelErr(null); }} />
                        ))}
                      </View>
                    ) : null}
                  </View>
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>API key (optional)</Text>
                    <TextInput
                      value={modelForm.apiKey}
                      onChangeText={(v) => { setModelForm((f) => ({ ...f, apiKey: v })); if (modelErr) setModelErr(null); }}
                      placeholder="sk-..."
                      placeholderTextColor={c.foregroundMuted}
                      secureTextEntry autoCapitalize="none" autoCorrect={false}
                      editable={!addModelMut.isPending}
                      style={textInputStyle(c)}
                    />
                  </View>
                  <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Alias</Text>
                      <TextInput
                        value={modelForm.alias}
                        onChangeText={(v) => { setModelForm((f) => ({ ...f, alias: v })); if (modelErr) setModelErr(null); }}
                        placeholder="my-model"
                        placeholderTextColor={c.foregroundMuted}
                        autoCapitalize="none" autoCorrect={false}
                        editable={!addModelMut.isPending}
                        style={textInputStyle(c)}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Context window</Text>
                      <TextInput
                        value={modelForm.contextWindow}
                        onChangeText={(v) => {
                          const n = Number(v.trim());
                          setModelForm((f) => {
                            if (!f.compactionTouched && Number.isInteger(n) && n >= 1024 && n <= 10_000_000) {
                              const def = defaultCompactionForContext(n, compDefaults);
                              return { ...f, contextWindow: v, reserveTokens: String(def.reserve), keepRecentTokens: String(def.keep) };
                            }
                            return { ...f, contextWindow: v };
                          });
                          if (modelErr) setModelErr(null);
                        }}
                        placeholder="262144"
                        placeholderTextColor={c.foregroundMuted}
                        keyboardType="numeric"
                        editable={!addModelMut.isPending}
                        style={textInputStyle(c)}
                      />
                    </View>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 18, paddingTop: 2 }}>
                    <CompactSwitch c={c} label="Reasoning" value={modelForm.reasoning} disabled={addModelMut.isPending} onValueChange={(v) => setModelForm((f) => ({ ...f, reasoning: v }))} />
                    <CompactSwitch c={c} label="Vision" value={modelForm.vision} disabled={addModelMut.isPending} onValueChange={(v) => setModelForm((f) => ({ ...f, vision: v }))} />
                  </View>
                </View>
              )}

              <CompactionFields
                c={c} compact={layout.compact}
                reserve={modelForm.reserveTokens} keep={modelForm.keepRecentTokens}
                reservePlaceholder={String(compDefaults.baseReserve)} keepPlaceholder={String(compDefaults.baseKeep)}
                editable={!addModelMut.isPending}
                onChangeReserve={(v) => { setModelForm((f) => ({ ...f, reserveTokens: v, compactionTouched: true })); if (modelErr) setModelErr(null); }}
                onChangeKeep={(v) => { setModelForm((f) => ({ ...f, keepRecentTokens: v, compactionTouched: true })); if (modelErr) setModelErr(null); }}
              />

              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                Restarts gateway (~10 s). Sleep & Wake running Pi workspaces to apply.
              </Text>
            </ScrollView>
            <ModalFooter c={c} error={modelErr} submitLabel={addModelMut.isPending ? "Adding…" : "Add model"} busy={addModelMut.isPending} submitDisabled={modelForm.source === "ollama" && ollamaInfoQuery.isFetching} onCancel={closeAddModel} onSubmit={submitAddModel} />
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={editTarget ? `Edit ${editTarget.alias}` : "Edit model"}
        open={editTarget !== null}
        onOpenChange={(next) => { if (!updateModelMut.isPending && !next) closeEditModel(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <ScrollView style={{ maxHeight: layout.compact ? 400 : 480, ...scrollPadStyle }} contentContainerStyle={scrollContentStyle}>
              {editTarget ? (
                <>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                    {editTarget.model.replace(/^ollama_chat\//, "")}{editTarget.apiBase ? ` (${hostLabel(editTarget.apiBase)})` : ""}
                  </Text>

                  {isManagedOllama(editTarget) ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <TagPill c={c} label={`${formatContextWindow(editTarget.contextWindow)} context`} />
                      {editTarget.reasoning ? <TagPill c={c} label="Reasoning" /> : null}
                      {editTarget.input.includes("image") ? <TagPill c={c} label="Vision" /> : null}
                    </View>
                  ) : (
                    <>
                      <View style={{ gap: 6 }}>
                        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Context window</Text>
                        <TextInput
                          value={editForm.contextWindow}
                          onChangeText={(v) => { setEditForm((f) => ({ ...f, contextWindow: v })); if (editErr) setEditErr(null); }}
                          placeholder="262144"
                          placeholderTextColor={c.foregroundMuted}
                          keyboardType="numeric"
                          editable={!updateModelMut.isPending}
                          style={textInputStyle(c)}
                        />
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 18 }}>
                        <CompactSwitch c={c} label="Reasoning" value={editForm.reasoning} disabled={updateModelMut.isPending} onValueChange={(v) => setEditForm((f) => ({ ...f, reasoning: v }))} />
                        <CompactSwitch c={c} label="Vision" value={editForm.vision} disabled={updateModelMut.isPending} onValueChange={(v) => setEditForm((f) => ({ ...f, vision: v }))} />
                      </View>
                      <View style={{ gap: 6 }}>
                        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>API key (optional)</Text>
                        <TextInput
                          value={editForm.apiKey}
                          onChangeText={(v) => { setEditForm((f) => ({ ...f, apiKey: v })); if (editErr) setEditErr(null); }}
                          placeholder={editTarget.hasApiKey ? "Leave empty to keep current key" : "sk-..."}
                          placeholderTextColor={c.foregroundMuted}
                          secureTextEntry autoCapitalize="none" autoCorrect={false}
                          editable={!updateModelMut.isPending}
                          style={textInputStyle(c)}
                        />
                      </View>
                    </>
                  )}

                  <CompactionFields
                    c={c} compact={layout.compact}
                    reserve={editForm.reserveTokens} keep={editForm.keepRecentTokens}
                    reservePlaceholder={String(compDefaults.baseReserve)} keepPlaceholder={String(compDefaults.baseKeep)}
                    editable={!updateModelMut.isPending}
                    onChangeReserve={(v) => { setEditForm((f) => ({ ...f, reserveTokens: v })); if (editErr) setEditErr(null); }}
                    onChangeKeep={(v) => { setEditForm((f) => ({ ...f, keepRecentTokens: v })); if (editErr) setEditErr(null); }}
                  />

                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    {isManagedOllama(editTarget)
                      ? "Sleep & Wake running Pi workspaces to apply."
                      : "Sleep & Wake running Pi workspaces to apply.\nKey or reasoning changes restart the gateway (~10 s)."}
                  </Text>
                </>
              ) : null}
            </ScrollView>
            <ModalFooter c={c} error={editErr} submitLabel={updateModelMut.isPending ? "Saving…" : "Save changes"} busy={updateModelMut.isPending} onCancel={closeEditModel} onSubmit={submitEditModel} />
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={deleteTarget ? `Delete ${deleteTarget.alias}` : "Delete model"}
        open={deleteTarget !== null}
        onOpenChange={(next) => { if (!deleteModelMut.isPending && !next) { setDeleteTarget(null); setDeleteErr(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              Removes this model and its API key from the gateway.{"\n"}Restarts gateway (~10 s); Sleep & Wake running Pi workspaces.
            </Text>
            <ModalFooter
              c={c} error={deleteErr} submitLabel={deleteModelMut.isPending ? "Deleting…" : "Delete model"} submitVariant="danger"
              busy={deleteModelMut.isPending}
              onCancel={() => { setDeleteTarget(null); setDeleteErr(null); }}
              onSubmit={() => deleteTarget && deleteModelMut.mutate(deleteTarget.alias)}
            />
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
