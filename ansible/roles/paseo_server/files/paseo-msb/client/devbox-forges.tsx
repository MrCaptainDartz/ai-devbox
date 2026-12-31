import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  addForgeRpc,
  deleteForgeRpc,
  deleteForgeTokenRpc,
  FORGE_SSH_USER_RE,
  generateForgeSshKeyRpc,
  listForgeCredentialsRpc,
  parseSecretHosts,
  scanForgeHostKeyRpc,
  updateForgeSshKeyRpc,
  updateForgeTokenRpc,
  validateForgeApiHosts,
  validateForgeName,
  validateSecretHost,
  type ForgeCredential,
  type ScannedHostKey,
} from "../shared/secrets";
import { cardStyle, CompactSwitch, errMsg, forgeLabel, PillButton, rowCardStyle, TabStateCard, TagPill, textInputStyle } from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

const EMPTY_ADD_FORM = {
  name: "",
  host: "",
  port: "22",
  sshUser: "git",
  apiHosts: "",
  lfsBase: "",
  hostKey: "",
  generateSshKey: true,
  privateKey: "",
};

export function DevboxForgesTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listForges = useRpc(listForgeCredentialsRpc);
  const addForge = useRpc(addForgeRpc);
  const deleteForge = useRpc(deleteForgeRpc);
  const scanHostKey = useRpc(scanForgeHostKeyRpc);
  const updateForgeToken = useRpc(updateForgeTokenRpc);
  const deleteForgeToken = useRpc(deleteForgeTokenRpc);
  const updateForgeSshKey = useRpc(updateForgeSshKeyRpc);
  const generateForgeSshKey = useRpc(generateForgeSshKeyRpc);

  const forgesQueryKey = ["devbox-forge-credentials", host.id] as const;
  const projectsQueryKey = ["devbox-projects", host.id] as const;
  const forgesQuery = useQuery({
    queryKey: forgesQueryKey,
    queryFn: () => listForges({}),
    staleTime: 15_000,
  });
  const forges = forgesQuery.data?.forges ?? [];

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_ADD_FORM);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [scannedKeys, setScannedKeys] = useState<ScannedHostKey[]>([]);

  const [forgeTokenTarget, setForgeTokenTarget] = useState<ForgeCredential | null>(null);
  const [forgeTokenInput, setForgeTokenInput] = useState("");
  const [forgeTokenErr, setForgeTokenErr] = useState<string | null>(null);
  const [confirmRemoveToken, setConfirmRemoveToken] = useState(false);

  const [forgeKeyTarget, setForgeKeyTarget] = useState<ForgeCredential | null>(null);
  const [forgeKeyMode, setForgeKeyMode] = useState<"generate" | "paste">("generate");
  const [forgeKeyInput, setForgeKeyInput] = useState("");
  const [forgeKeyErr, setForgeKeyErr] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ForgeCredential | null>(null);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const closeAddModal = () => {
    setAddOpen(false);
    setAddForm(EMPTY_ADD_FORM);
    setAddErr(null);
    setScannedKeys([]);
  };
  const closeTokenModal = () => { setForgeTokenTarget(null); setForgeTokenInput(""); setForgeTokenErr(null); setConfirmRemoveToken(false); };
  const closeKeyModal = () => { setForgeKeyTarget(null); setForgeKeyMode("generate"); setForgeKeyInput(""); setForgeKeyErr(null); };
  const closeDeleteModal = () => { setDeleteTarget(null); setDeleteErr(null); };

  const invalidateForgeQueries = () => {
    void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    void queryClient.invalidateQueries({ queryKey: projectsQueryKey });
    void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
  };

  const scanMut = useMutation({
    mutationFn: ({ scanHost, scanPort }: { scanHost: string; scanPort: number }) =>
      scanHostKey({ host: scanHost, port: scanPort }),
    onSuccess: (res) => {
      setScannedKeys(res.keys);
      if (res.keys[0]) setAddForm((f) => ({ ...f, hostKey: res.keys[0].hostKey }));
      setAddErr(null);
    },
    onError: (err) => setAddErr(errMsg(err)),
  });

  const addMut = useMutation({
    mutationFn: (payload: {
      name: string;
      host: string;
      port: number;
      sshUser: string;
      apiHosts: string[];
      lfsBase: string;
      hostKey: string;
      generateSshKey: boolean;
      privateKey?: string;
    }) => addForge(payload),
    onSuccess: ({ forge }, payload) => {
      closeAddModal();
      toast.show(
        payload.generateSshKey
          ? `Added ${forge.name} with ECDSA P-384 key (copy public key to register on forge)`
          : `Added ${forge.name} with SSH key`,
        { variant: "success" },
      );
      invalidateForgeQueries();
    },
    onError: (err) => setAddErr(errMsg(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (name: string) => deleteForge({ forge: name }),
    onSuccess: ({ deleted, destroyedArchives }) => {
      closeDeleteModal();
      toast.show(
        destroyedArchives.length > 0
          ? `Deleted ${deleted} and ${destroyedArchives.length} archived workspace(s)`
          : `Deleted ${deleted}`,
        { variant: "success" },
      );
      invalidateForgeQueries();
    },
    onError: (err) => setDeleteErr(errMsg(err)),
  });

  const forgeTokenMut = useMutation({
    mutationFn: (forge: ForgeCredential) => updateForgeToken({ forge: forge.name, token: forgeTokenInput }),
    onSuccess: ({ name }, forge) => {
      closeTokenModal();
      toast.show(
        forge.hasToken
          ? `Updated ${name} API token (Sleep/Wake running VMs; sleeping VMs pick it up on Wake)`
          : `Saved ${name} API token (Rebuild existing ${name} workspaces to attach $FORGE_TOKEN)`,
        { variant: "success" },
      );
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeTokenErr(errMsg(err)),
  });

  const forgeTokenDeleteMut = useMutation({
    mutationFn: (forge: ForgeCredential) => deleteForgeToken({ forge: forge.name }),
    onSuccess: ({ name }) => {
      closeTokenModal();
      toast.show(`Removed ${name} API token (Sleep/Wake or Rebuild workspaces to apply)`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeTokenErr(errMsg(err)),
  });

  const forgeKeyMut = useMutation({
    mutationFn: (forge: ForgeCredential) => updateForgeSshKey({ forge: forge.name, privateKey: forgeKeyInput }),
    onSuccess: ({ name }) => {
      closeKeyModal();
      toast.show(`Updated ${name} SSH key (takes effect on next Git fetch/push)`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeKeyErr(errMsg(err)),
  });

  const forgeGenKeyMut = useMutation({
    mutationFn: (forge: ForgeCredential) => generateForgeSshKey({ forge: forge.name }),
    onSuccess: ({ name }) => {
      closeKeyModal();
      toast.show(`Generated ECDSA P-384 key for ${name} (copy public key to register on forge)`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeKeyErr(errMsg(err)),
  });

  const parsePort = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return 22;
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
  };

  const triggerScan = () => {
    if (scanMut.isPending || addMut.isPending) return;
    const hostErr = validateSecretHost(addForm.host);
    if (hostErr) { setAddErr(hostErr); return; }
    const port = parsePort(addForm.port);
    if (port === null) { setAddErr("SSH port must be an integer between 1 and 65535."); return; }
    setAddErr(null);
    scanMut.mutate({ scanHost: addForm.host.trim().toLowerCase(), scanPort: port });
  };

  const submitAddForge = () => {
    if (addMut.isPending || scanMut.isPending) return;
    const nameErr = validateForgeName(addForm.name);
    if (nameErr) { setAddErr(nameErr); return; }
    const hostErr = validateSecretHost(addForm.host);
    if (hostErr) { setAddErr(hostErr); return; }
    const port = parsePort(addForm.port);
    if (port === null) { setAddErr("SSH port must be an integer between 1 and 65535."); return; }
    const sshUser = addForm.sshUser.trim() || "git";
    if (!FORGE_SSH_USER_RE.test(sshUser)) { setAddErr("SSH user must match [A-Za-z0-9][A-Za-z0-9._-]*."); return; }
    const apiHosts = parseSecretHosts(addForm.apiHosts);
    const apiErr = validateForgeApiHosts(apiHosts);
    if (apiErr) { setAddErr(apiErr); return; }
    const lfsBase = addForm.lfsBase.trim().replace(/\/+$/, "");
    if (lfsBase && !/^https:\/\/[A-Za-z0-9._:/-]+$/.test(lfsBase)) { setAddErr("LFS base URL must be a valid https:// URL."); return; }
    const hostKey = addForm.hostKey.trim();
    if (!hostKey) { setAddErr("SSH host key is required (click Scan or paste a known_hosts line)."); return; }
    if (/[\0\r\n]/.test(hostKey)) { setAddErr("SSH host key must be a single line."); return; }
    if (!addForm.generateSshKey && !addForm.privateKey.trim()) {
      setAddErr("SSH private key is required when key generation is disabled.");
      return;
    }
    setAddErr(null);
    addMut.mutate({
      name: addForm.name.trim().toLowerCase(),
      host: addForm.host.trim().toLowerCase(),
      port,
      sshUser,
      apiHosts,
      lfsBase,
      hostKey,
      generateSshKey: addForm.generateSshKey,
      ...(addForm.generateSshKey ? {} : { privateKey: addForm.privateKey }),
    });
  };

  const submitForgeToken = () => {
    if (forgeTokenMut.isPending || forgeTokenDeleteMut.isPending || !forgeTokenTarget) return;
    if (!forgeTokenInput) { setForgeTokenErr("Forge API token is required."); return; }
    if (/[\0\r\n]/.test(forgeTokenInput)) { setForgeTokenErr("Forge API token must be a single line."); return; }
    setForgeTokenErr(null);
    forgeTokenMut.mutate(forgeTokenTarget);
  };

  const submitForgeKey = () => {
    if (forgeKeyMut.isPending || forgeGenKeyMut.isPending || !forgeKeyTarget) return;
    if (forgeKeyMode === "generate") {
      setForgeKeyErr(null);
      forgeGenKeyMut.mutate(forgeKeyTarget);
      return;
    }
    if (!forgeKeyInput.trim()) { setForgeKeyErr("SSH private key is required."); return; }
    setForgeKeyErr(null);
    forgeKeyMut.mutate(forgeKeyTarget);
  };

  const handleCopyPublicKey = async (forge: ForgeCredential) => {
    try {
      await copyText(forge.sshPublicKey);
      toast.show(`Copied ${forge.name} SSH public key`, { variant: "success" });
    } catch {
      toast.error("Could not copy SSH public key to clipboard");
    }
  };

  const pad = layout.compact ? 14 : 24;
  const busy = addMut.isPending || deleteMut.isPending || forgeTokenMut.isPending || forgeTokenDeleteMut.isPending || forgeKeyMut.isPending || forgeGenKeyMut.isPending;
  const selectedScan = scannedKeys.find((k) => k.hostKey === addForm.hostKey.trim()) ?? null;
  const deleteBlocked = Boolean(deleteTarget && (deleteTarget.importedProjects > 0 || deleteTarget.activeWorkspaces > 0));

  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 16 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", justifyContent: "space-between", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>Forges</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Git SSH keys and $FORGE_TOKEN, auto-applied to matching forge workspaces.
            </Text>
          </View>
          <View style={{ flexDirection: "row", justifyContent: layout.compact ? "flex-end" : "flex-start" }}>
            <PillButton
              c={c}
              icon="Plus"
              label="Add forge"
              variant="surface"
              disabled={busy}
              onPress={() => { setAddForm(EMPTY_ADD_FORM); setAddErr(null); setScannedKeys([]); setAddOpen(true); }}
            />
          </View>
        </View>

        {forgesQuery.isLoading ? (
          <TabStateCard c={c} message="Loading forges…" />
        ) : forgesQuery.isError ? (
          <TabStateCard
            c={c}
            tone="danger"
            message={`Could not load forges: ${errMsg(forgesQuery.error)}`}
            action={<PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void forgesQuery.refetch()} />}
          />
        ) : forges.length === 0 ? (
          <TabStateCard
            c={c}
            icon="GitBranch"
            title="No forges configured"
            message="Add a Git forge to enable git-broker SSH access and $FORGE_TOKEN."
            action={
              <PillButton
                c={c}
                icon="Plus"
                label="Add forge"
                variant="surface"
                disabled={busy}
                onPress={() => { setAddForm(EMPTY_ADD_FORM); setAddErr(null); setScannedKeys([]); setAddOpen(true); }}
              />
            }
          />
        ) : (
          <View style={{ gap: 10 }}>
            {forges.map((forge) => {
              const hostsLabel = [
                forge.port !== 22 ? `${forge.host}:${forge.port}` : forge.host,
                ...forge.apiHosts,
              ].join(", ");
              return (
                <View key={forge.name} style={rowCardStyle(c, layout.compact)}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                    <View style={{ paddingTop: 2 }}>
                      <Icon name="GitBranch" size={16} color={c.foregroundMuted} />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{forgeLabel(forge.name)}</Text>
                        <TagPill c={c} label={forge.hasSshKey ? "SSH" : "No SSH key"} color={forge.hasSshKey ? c.statusSuccess : (c.statusWarning ?? c.accent)} />
                        <TagPill c={c} label={forge.hasToken ? "API token" : "No API token"} color={forge.hasToken ? c.statusSuccess : c.foregroundMuted} />
                      </View>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13 }}>{hostsLabel}</Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
                    {forge.sshPublicKey ? (
                      <PillButton
                        c={c}
                        icon="Copy"
                        variant="outline"
                        size="xs"
                        accessibilityLabel={`Copy ${forge.name} SSH public key`}
                        disabled={busy}
                        onPress={() => void handleCopyPublicKey(forge)}
                      />
                    ) : null}
                    <PillButton
                      c={c}
                      icon="KeyRound"
                      label="SSH key"
                      variant="surface"
                      size="xs"
                      disabled={busy}
                      onPress={() => { setForgeKeyTarget(forge); setForgeKeyMode("generate"); setForgeKeyInput(""); setForgeKeyErr(null); }}
                    />
                    <PillButton
                      c={c}
                      icon="RefreshCw"
                      label="API token"
                      variant="surface"
                      size="xs"
                      disabled={busy}
                      onPress={() => { setForgeTokenTarget(forge); setForgeTokenInput(""); setForgeTokenErr(null); }}
                    />
                    <PillButton
                      c={c}
                      icon="Trash2"
                      variant="outline"
                      size="xs"
                      accessibilityLabel={`Delete ${forge.name}`}
                      disabled={busy}
                      onPress={() => { setDeleteTarget(forge); setDeleteErr(null); }}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <Modal
        title="Add forge"
        open={addOpen}
        onOpenChange={(next) => { if (!addMut.isPending && !scanMut.isPending && !next) closeAddModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Name (slug)</Text>
              <TextInput
                value={addForm.name}
                onChangeText={(t) => { setAddForm((f) => ({ ...f, name: t })); if (addErr) setAddErr(null); }}
                placeholder="github"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 2, gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>SSH host</Text>
                <TextInput
                  value={addForm.host}
                  onChangeText={(t) => {
                    const wasScanned = scannedKeys.some((k) => k.hostKey === addForm.hostKey.trim());
                    setAddForm((f) => ({ ...f, host: t, ...(wasScanned ? { hostKey: "" } : {}) }));
                    setScannedKeys([]);
                    if (addErr) setAddErr(null);
                  }}
                  placeholder="github.com"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!addMut.isPending && !scanMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
              <View style={{ width: 72, gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Port</Text>
                <TextInput
                  value={addForm.port}
                  onChangeText={(t) => {
                    const wasScanned = scannedKeys.some((k) => k.hostKey === addForm.hostKey.trim());
                    setAddForm((f) => ({ ...f, port: t, ...(wasScanned ? { hostKey: "" } : {}) }));
                    setScannedKeys([]);
                    if (addErr) setAddErr(null);
                  }}
                  placeholder="22"
                  placeholderTextColor={c.foregroundMuted}
                  keyboardType="numeric"
                  editable={!addMut.isPending && !scanMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
              <View style={{ width: 76, gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>User</Text>
                <TextInput
                  value={addForm.sshUser}
                  onChangeText={(t) => { setAddForm((f) => ({ ...f, sshUser: t })); if (addErr) setAddErr(null); }}
                  placeholder="git"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
            </View>

            <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 8 }}>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>API hosts (optional)</Text>
                <TextInput
                  value={addForm.apiHosts}
                  onChangeText={(t) => { setAddForm((f) => ({ ...f, apiHosts: t })); if (addErr) setAddErr(null); }}
                  placeholder="api.github.com"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>LFS URL (optional)</Text>
                <TextInput
                  value={addForm.lfsBase}
                  onChangeText={(t) => { setAddForm((f) => ({ ...f, lfsBase: t })); if (addErr) setAddErr(null); }}
                  placeholder="https://github.com"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>SSH host key</Text>
                <PillButton
                  c={c}
                  icon="Scan"
                  label={scanMut.isPending ? "Scanning…" : "Scan"}
                  variant="surface"
                  size="xs"
                  disabled={addMut.isPending || scanMut.isPending || !addForm.host.trim()}
                  onPress={triggerScan}
                />
              </View>
              <TextInput
                value={addForm.hostKey}
                onChangeText={(t) => { setAddForm((f) => ({ ...f, hostKey: t })); if (addErr) setAddErr(null); }}
                placeholder="host key-type AAAA... (click Scan or paste)"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!addMut.isPending && !scanMut.isPending}
                style={textInputStyle(c, 12)}
              />
              {scannedKeys.length > 0 ? (
                <View style={{ gap: 6 }}>
                  {scannedKeys.length > 1 ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {scannedKeys.map((k) => {
                        const active = addForm.hostKey.trim() === k.hostKey;
                        return (
                          <Pressable
                            key={k.hostKey}
                            accessibilityRole="button"
                            onPress={() => setAddForm((f) => ({ ...f, hostKey: k.hostKey }))}
                            style={{
                              backgroundColor: active ? c.surface2 : c.surface1,
                              borderColor: active ? c.accent : c.border,
                              borderWidth: 1,
                              borderRadius: 999,
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                            }}
                          >
                            <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 11, fontWeight: active ? "600" : "500" }}>
                              {k.keyType}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  {selectedScan?.fingerprint ? (
                    <Text selectable style={{ color: c.foregroundMuted, fontSize: 11 }}>
                      Verify fingerprint: {selectedScan.fingerprint}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 2 }}>
              <CompactSwitch
                c={c}
                icon="KeyRound"
                label="Generate ECDSA P-384 SSH key"
                value={addForm.generateSshKey}
                disabled={addMut.isPending}
                onValueChange={(next) => { setAddForm((f) => ({ ...f, generateSshKey: next })); if (addErr) setAddErr(null); }}
              />
            </View>

            {!addForm.generateSshKey ? (
              <View style={{ gap: 8 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>OpenSSH private key (unencrypted)</Text>
                <TextInput
                  value={addForm.privateKey}
                  onChangeText={(t) => { setAddForm((f) => ({ ...f, privateKey: t })); if (addErr) setAddErr(null); }}
                  placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----"}
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  multiline
                  numberOfLines={5}
                  textAlignVertical="top"
                  editable={!addMut.isPending}
                  style={{ ...textInputStyle(c, 12), minHeight: 96 }}
                />
              </View>
            ) : null}

            {addErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{addErr}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={addMut.isPending || scanMut.isPending} onPress={closeAddModal} />
              <PillButton c={c} label={addMut.isPending ? "Adding…" : "Add forge"} variant="primary" size="md" flex disabled={addMut.isPending || scanMut.isPending} onPress={submitAddForge} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={forgeTokenTarget ? `API token for ${forgeLabel(forgeTokenTarget.name)}` : "Update forge API token"}
        open={forgeTokenTarget !== null}
        onOpenChange={(next) => { if (!forgeTokenMut.isPending && !forgeTokenDeleteMut.isPending && !next) closeTokenModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {forgeTokenTarget ? (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <TagPill c={c} label="FORGE_TOKEN" color={c.statusSuccess} />
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                  {[forgeTokenTarget.host, ...forgeTokenTarget.apiHosts].join(", ")}
                </Text>
              </View>
            ) : null}
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>API token</Text>
              <TextInput
                value={forgeTokenInput}
                onChangeText={(t) => { setForgeTokenInput(t); setConfirmRemoveToken(false); if (forgeTokenErr) setForgeTokenErr(null); }}
                placeholder="Paste forge API token"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!forgeTokenMut.isPending && !forgeTokenDeleteMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              {"Write-only under devbox.\nSleep & Wake running workspaces to apply (or Rebuild if none was set)."}
            </Text>
            {forgeTokenErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{forgeTokenErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={forgeTokenMut.isPending || forgeTokenDeleteMut.isPending} onPress={closeTokenModal} />
              {forgeTokenTarget?.hasToken ? (
                <PillButton
                  c={c}
                  label={forgeTokenDeleteMut.isPending ? "Removing…" : confirmRemoveToken ? "Confirm?" : "Remove"}
                  variant={confirmRemoveToken ? "danger" : "dangerText"}
                  size="md"
                  disabled={forgeTokenMut.isPending || forgeTokenDeleteMut.isPending}
                  onPress={() => {
                    if (!confirmRemoveToken) { setConfirmRemoveToken(true); return; }
                    if (forgeTokenTarget) forgeTokenDeleteMut.mutate(forgeTokenTarget);
                  }}
                />
              ) : null}
              <PillButton c={c} label={forgeTokenMut.isPending ? "Saving…" : "Update token"} variant="primary" size="md" flex disabled={forgeTokenMut.isPending || forgeTokenDeleteMut.isPending} onPress={submitForgeToken} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={forgeKeyTarget ? `SSH key for ${forgeLabel(forgeKeyTarget.name)}` : "Update forge SSH key"}
        open={forgeKeyTarget !== null}
        onOpenChange={(next) => { if (!forgeKeyMut.isPending && !forgeGenKeyMut.isPending && !next) closeKeyModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {forgeKeyTarget ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {`${forgeKeyTarget.sshUser}@${forgeKeyTarget.host}${forgeKeyTarget.port !== 22 ? `:${forgeKeyTarget.port}` : ""}`}
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 3, gap: 4 }}>
              {(["generate", "paste"] as const).map((mode) => {
                const active = forgeKeyMode === mode;
                return (
                  <Pressable
                    key={mode}
                    accessibilityRole="button"
                    disabled={forgeKeyMut.isPending || forgeGenKeyMut.isPending}
                    onPress={() => { setForgeKeyMode(mode); setForgeKeyErr(null); }}
                    style={{ flex: 1, alignItems: "center", backgroundColor: active ? c.surface2 : "transparent", borderRadius: 7, paddingVertical: 6 }}
                  >
                    <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: active ? "600" : "500" }}>
                      {mode === "generate" ? "Generate P-384" : "Paste key"}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {forgeKeyMode === "generate" ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {forgeKeyTarget?.hasSshKey
                  ? "Replaces the current key immediately on next Git fetch/push.\nCopy the new public key afterwards and register it on your forge."
                  : "Generates an ECDSA P-384 keypair directly inside git-broker.\nCopy the public key afterwards and register it on your forge."}
              </Text>
            ) : (
              <>
                <View style={{ gap: 8 }}>
                  <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>OpenSSH private key (unencrypted)</Text>
                  <TextInput
                    value={forgeKeyInput}
                    onChangeText={(t) => { setForgeKeyInput(t); if (forgeKeyErr) setForgeKeyErr(null); }}
                    placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----"}
                    placeholderTextColor={c.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    multiline
                    numberOfLines={6}
                    textAlignVertical="top"
                    editable={!forgeKeyMut.isPending}
                    style={{ ...textInputStyle(c, 12), minHeight: 112 }}
                  />
                </View>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {forgeKeyTarget?.hasSshKey
                    ? "Replaces the current key immediately on next Git fetch/push.\nRegister the matching public key on the forge."
                    : "Write-only under git-broker, active on next Git fetch/push.\nRegister the matching public key on the forge."}
                </Text>
              </>
            )}

            {forgeKeyErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{forgeKeyErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={forgeKeyMut.isPending || forgeGenKeyMut.isPending} onPress={closeKeyModal} />
              <PillButton
                c={c}
                label={
                  forgeKeyMode === "generate"
                    ? (forgeGenKeyMut.isPending ? "Generating…" : forgeKeyTarget?.hasSshKey ? "Replace key" : "Generate key")
                    : (forgeKeyMut.isPending ? "Saving…" : forgeKeyTarget?.hasSshKey ? "Replace SSH key" : "Save SSH key")
                }
                variant="primary"
                size="md"
                flex
                disabled={forgeKeyMut.isPending || forgeGenKeyMut.isPending}
                onPress={submitForgeKey}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={deleteTarget ? `Delete ${forgeLabel(deleteTarget.name)}` : "Delete forge"}
        open={deleteTarget !== null}
        onOpenChange={(next) => { if (!deleteMut.isPending && !next) closeDeleteModal(); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            {deleteBlocked && deleteTarget ? (
              <View style={cardStyle(c, c.statusWarning ?? c.accent)}>
                <Text style={{ color: c.foreground, fontSize: 13 }}>
                  {`Cannot delete ${forgeLabel(deleteTarget.name)} while used by `}
                  {[
                    deleteTarget.importedProjects > 0 ? `${deleteTarget.importedProjects} imported project(s)` : "",
                    deleteTarget.activeWorkspaces > 0 ? `${deleteTarget.activeWorkspaces} workspace(s)` : "",
                  ].filter(Boolean).join(" and ")}
                  . Remove projects and destroy workspaces first (archived workspaces are removed with the forge).
                </Text>
              </View>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
                {"Removes config, SSH key, API token, and archived workspaces.\nRemote repositories on your forge are untouched."}
              </Text>
            )}
            {deleteErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{deleteErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={deleteMut.isPending} onPress={closeDeleteModal} />
              <PillButton
                c={c}
                label={deleteMut.isPending ? "Deleting…" : "Delete forge"}
                variant="danger"
                size="md"
                flex
                disabled={deleteMut.isPending || deleteBlocked || !deleteTarget}
                onPress={() => deleteTarget && deleteMut.mutate(deleteTarget.name)}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
