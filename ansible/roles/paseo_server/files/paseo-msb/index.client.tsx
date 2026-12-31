import {
  type PluginButtonContentProps,
  type PluginButtonIconProps,
  type PluginChatFooterItemProps,
  type PluginClientContext,
  type PluginNewWorkspaceItemProps,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  type PluginWorkspaceRowBadgeItemProps,
  useAgent,
  useComposer,
  useNewWorkspace,
  useRpc,
  useWorkspace,
} from "@getpaseo/plugin/client";
import {
  copyText,
  Icon,
  Modal,
  ScrollView,
  SidebarRow,
  TextInput,
  Toggle,
  useToast,
  WorkspaceRowBadge,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react";
import { KeyboardAvoidingView, Linking, Modal as RNModal, Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import { BOTS_PLUGIN_ROOTS, LAN_ENABLED, WORK_ROOT, WORKER_MEMORY_DEFAULT_GB, WORKER_MEMORY_PRESETS_GB } from "./shared/config";
import { sanitizeBranchName } from "./shared/git";
import {
  listWorkspaceApprovalsRpc,
  parseLanRules,
  resolveWorkspaceApprovalRpc,
  validateLanRules,
  type WorkspaceApprovalRequest,
} from "./shared/lan";
import { listPortsRpc, startPortForwardRpc, stopPortForwardRpc } from "./shared/ports";
import { deleteProjectRpc, importProjectRpc, listProjectsRpc, syncProjectsRpc } from "./shared/projects";
import {
  getSandboxStatusRpc,
  rebuildSandboxRpc,
  setSandboxKeepAliveRpc,
  setSandboxPowerRpc,
  type InternetPolicy,
  type SandboxStatus,
} from "./shared/sandbox";
import {
  deleteSecretRpc,
  formatSecretEndpoint,
  listForgeCredentialsRpc,
  listSecretsRpc,
  parseSecretHosts,
  updateForgeSshKeyRpc,
  updateForgeTokenRpc,
  upsertSecretRpc,
  validateSecretEnv,
  validateSecretHosts,
  validateSecretName,
  type ForgeCredential,
  type SecretMetadata,
} from "./shared/secrets";

type Colors = PluginScreenProps["theme"]["colors"];
type SandboxProfile = "worker" | "full" | "bot";

const NORMALIZED_WORK_ROOT = WORK_ROOT.replace(/\/+$/, "");
const BOT_PREFIX = `${NORMALIZED_WORK_ROOT}/_bot/`;
const WORK_PREFIX = `${NORMALIZED_WORK_ROOT}/`;
const BOTS_PLUGIN_PREFIXES = BOTS_PLUGIN_ROOTS.map((r) => `${r.replace(/\/+$/, "")}/`);
const workSlug = (path: string | null | undefined): string =>
  path && path.startsWith(WORK_PREFIX) ? (path.slice(WORK_PREFIX.length).split("/")[2] ?? "") : "";
const isBotPath = (path: string | null | undefined): boolean =>
  Boolean(path && (path.startsWith(BOT_PREFIX) || BOTS_PLUGIN_PREFIXES.some((prefix) => path.startsWith(prefix))));
const isFullPath = (path: string | null | undefined): boolean => workSlug(path).startsWith("wfull");
const COMMON_FORWARD_PORTS = [80, 3000, 5173, 8000, 8080] as const;

const INTERNET_OPTIONS: readonly { value: InternetPolicy; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "inference", label: "Inference" },
  { value: "deny", label: "Deny" },
];

const parseInternetPolicy = (raw: unknown): InternetPolicy =>
  raw === "inference" || raw === "deny" ? raw : "allow";

function internetPolicyNote(internet: InternetPolicy, forgeAllowed: boolean): string | null {
  if (internet === "inference") return "AI inference only, no public internet.";
  if (internet === "deny") {
    return forgeAllowed
      ? "Local inference and forge only, no internet."
      : "No internet or cloud inference, local only.";
  }
  return null;
}

function formatNetworkSummary(
  internet: InternetPolicy,
  lanRules: readonly string[],
  forgeAccess: boolean,
  hasForge: boolean,
  compact = false,
  secretCount = 0,
): string {
  const lanPart = lanRules.length === 0
    ? ""
    : lanRules.length === 1 && lanRules[0] === "private"
      ? "Private"
      : compact && (lanRules.length > 1 || lanRules[0].length > 16)
        ? "Custom LAN"
        : lanRules.join(", ");
  const base = internet === "allow"
    ? (lanPart ? `Internet · ${lanPart}` : "Internet")
    : internet === "inference"
      ? (lanPart ? `Inference · ${lanPart}` : "Inference")
      : (lanPart ? `LAN only · ${lanPart}` : "Offline");
  const forgePart = !hasForge ? "" : !forgeAccess ? " · Forge off" : internet === "deny" ? " · Forge" : "";
  const apiPart = secretCount > 0 ? ` · ${secretCount === 1 ? "1 secret" : `${secretCount} secrets`}` : "";
  return `${base}${forgePart}${apiPart}`;
}

const secretsQueryKey = (hostId: string) => ["devbox-secrets", hostId] as const;

function useDevboxSecrets(hostId: string, enabled = true) {
  const listSecrets = useRpc(listSecretsRpc);
  return useQuery({
    queryKey: secretsQueryKey(hostId),
    queryFn: () => listSecrets({}),
    enabled,
    staleTime: 15_000,
  });
}

function toggleSecretSelection(current: readonly string[], name: string, catalog: readonly { name: string; env: string }[]): string[] {
  if (current.includes(name)) return current.filter((n) => n !== name);
  const picked = catalog.find((s) => s.name === name);
  const byName = new Map(catalog.map((s) => [s.name, s]));
  const next = picked
    ? current.filter((n) => byName.get(n)?.env !== picked.env)
    : [...current];
  return [...next, name];
}

function useNewWorkspaceProjectInfo(hostId: string, projectId: string | undefined): { loaded: boolean; isImportedRepo: boolean; hasDeclaredForge: boolean } {
  const listProjects = useRpc(listProjectsRpc);
  const enabled = Boolean(projectId);
  const query = useQuery({
    queryKey: ["devbox-projects", hostId],
    queryFn: () => listProjects({}),
    enabled,
    staleTime: 30_000,
  });
  if (!enabled) return { loaded: true, isImportedRepo: false, hasDeclaredForge: false };
  if (query.isError) return { loaded: true, isImportedRepo: false, hasDeclaredForge: false };
  if (!query.isSuccess) return { loaded: false, isImportedRepo: false, hasDeclaredForge: false };
  const match = query.data.projects.find((p) => p.paseoProjectId === projectId);
  return {
    loaded: true,
    isImportedRepo: Boolean(match),
    hasDeclaredForge: Boolean(match && match.forge !== "public"),
  };
}

const PROFILE_OPTIONS: readonly { value: SandboxProfile; label: string; description: string; icon: string; warning?: boolean }[] = [
  { value: "worker", label: "Worker", description: "Git + Docker microVM, no Paseo control", icon: "Shield" },
  { value: "full", label: "Full Access", description: "Worker microVM + Paseo orchestration (manual only)", icon: "ShieldAlert", warning: true },
  { value: "bot", label: "Bot", description: "MicroVM with Paseo MCP control & /projects:ro, no git keys", icon: "Bot" },
];

function resolveSelectedProfile(projectName: string | null | undefined, hasProject: boolean, explicit: unknown, isImportedRepo = false): SandboxProfile {
  const defaultProfile: SandboxProfile = !isImportedRepo && (projectName === "bot" || projectName === "Bots") ? "bot" : "worker";
  if ((explicit === "bot" && hasProject) || explicit === "worker" || explicit === "full") return explicit;
  return defaultProfile;
}

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const textInputStyle = (c: Colors, fontSize = 13) => ({
  backgroundColor: c.surface2,
  color: c.foreground,
  borderColor: c.border,
  borderWidth: 1,
  borderRadius: 10,
  paddingHorizontal: 12,
  paddingVertical: fontSize > 13 ? 10 : 9,
  fontSize,
});

const cardStyle = (c: Colors, borderColor?: string) => ({
  backgroundColor: c.surface1,
  borderColor: borderColor ?? c.border,
  borderWidth: 1,
  borderRadius: 10,
  padding: 12,
});

function PillButton({
  c,
  label,
  icon,
  variant = "secondary",
  size = "sm",
  disabled,
  flex,
  accessibilityLabel,
  iconTint,
  onPress,
}: {
  c: Colors;
  label?: string;
  icon?: string;
  variant?: "primary" | "secondary" | "danger" | "dangerText" | "outline" | "surface";
  size?: "xs" | "sm" | "md";
  disabled?: boolean;
  flex?: boolean;
  accessibilityLabel?: string;
  iconTint?: string;
  onPress: () => void;
}) {
  const bg = variant === "primary" ? c.accent : variant === "danger" ? c.statusDanger : variant === "outline" ? "transparent" : variant === "surface" ? c.surface1 : c.surface2;
  const fg = variant === "primary" || variant === "danger" ? c.accentForeground : variant === "dangerText" ? c.statusDanger : c.foreground;
  const iconColor = iconTint ?? (variant === "outline" || variant === "surface" ? c.foregroundMuted : fg);
  const hasBorder = variant === "outline" || variant === "surface";
  const padX = !label ? 6 : size === "xs" ? 10 : size === "sm" ? 14 : 16;
  const padY = !label ? 6 : size === "xs" ? 5 : size === "sm" ? 7 : 10;
  const fontSize = size === "xs" ? 12 : size === "sm" ? 13 : 14;
  const iconSize = !label ? (size === "xs" ? 14 : 16) : size === "xs" ? 12 : 14;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        ...(flex ? { flex: 1, justifyContent: "center" as const } : {}),
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: pressed && hasBorder ? c.surface2 : bg,
        ...(hasBorder ? { borderColor: c.border, borderWidth: 1 } : {}),
        borderRadius: 999,
        paddingHorizontal: padX,
        paddingVertical: padY,
        opacity: disabled ? 0.45 : pressed && !hasBorder ? 0.85 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={iconSize} color={iconColor} /> : null}
      {label ? (
        <Text style={{ color: fg, fontSize, fontWeight: variant === "primary" || variant === "danger" ? "600" : "500" }} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

function CompactSwitch({
  c,
  label,
  icon,
  iconTint,
  value,
  disabled,
  dimWhenDisabled = true,
  onValueChange,
}: {
  c: Colors;
  label: string;
  icon?: string;
  iconTint?: string;
  value: boolean;
  disabled?: boolean;
  dimWhenDisabled?: boolean;
  onValueChange: (next: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      hitSlop={6}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        opacity: disabled && dimWhenDisabled ? 0.45 : 1,
      }}
    >
      {icon ? <Icon name={icon} size={13} color={iconTint ?? (value ? c.foreground : c.foregroundMuted)} /> : null}
      <Text style={{ color: value ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: "500" }} numberOfLines={1}>
        {label}
      </Text>
      <View
        style={{
          width: 32,
          height: 18,
          borderRadius: 999,
          padding: 2,
          justifyContent: "center",
          backgroundColor: value ? c.accent : c.surface2,
          borderWidth: 1,
          borderColor: value ? c.accent : c.border,
        }}
      >
        <View
          style={{
            width: 12,
            height: 12,
            borderRadius: 999,
            backgroundColor: value ? c.accentForeground : c.foregroundMuted,
            alignSelf: value ? "flex-end" : "flex-start",
          }}
        />
      </View>
    </Pressable>
  );
}

type AnchorRect = { x: number; y: number; width: number; height: number };

function useAnchoredEditor(locked = false) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const triggerRef = useRef<View>(null);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const show = useCallback(() => {
    const node = triggerRef.current;
    if (!node?.measureInWindow) { setAnchor(null); setOpen(true); return; }
    node.measureInWindow((x, y, width, height) => {
      setAnchor(width > 0 && height > 0 ? { x, y, width, height } : null);
      setOpen(true);
    });
  }, []);

  const close = useCallback(() => setOpen(false), []);
  const dismiss = useCallback(() => { if (!lockedRef.current) setOpen(false); }, []);
  return { open, anchor, triggerRef, show, close, dismiss };
}

// Mobile uses Paseo's native Modal; desktop uses a compact floating card anchored to the icon.
function AnchoredEditor({ c, title, anchor, sheet, onClose, children }: { c: Colors; title: string; anchor: AnchorRect | null; sheet: boolean; onClose: () => void; children: ReactNode }) {
  const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
  const [cardHeight, setCardHeight] = useState(0);
  const width = Math.min(320, Math.max(220, viewportWidth - 24));
  const maxHeight = Math.max(160, Math.min(viewportHeight - 24, Math.round(viewportHeight * 0.6)));
  const left = anchor
    ? Math.max(12, Math.min(anchor.x + anchor.width - width, viewportWidth - width - 12))
    : (viewportWidth - width) / 2;
  const top = anchor
    ? Math.max(12, Math.min(anchor.y + anchor.height + 6, viewportHeight - (cardHeight || 180) - 12))
    : Math.max(12, (viewportHeight - (cardHeight || 180)) / 2);

  useEffect(() => {
    if (sheet || Platform.OS !== "web") return;
    const target = globalThis as typeof globalThis & {
      addEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
      removeEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
    };
    const onKeyDown = (event: { key?: string }) => { if (event.key === "Escape") onClose(); };
    target.addEventListener?.("keydown", onKeyDown);
    return () => target.removeEventListener?.("keydown", onKeyDown);
  }, [sheet, onClose]);

  if (sheet) {
    return (
      <Modal title={title} open onOpenChange={(next) => { if (!next) onClose(); }}>
        <Modal.Content>
          <View style={{ gap: 12 }}>{children}</View>
        </Modal.Content>
      </Modal>
    );
  }

  return (
    <RNModal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <View style={{ flex: 1 }}>
          <Pressable
            accessibilityLabel="Close editor"
            onPress={onClose}
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
          />
          <View
            onLayout={(event) => setCardHeight(event.nativeEvent.layout.height)}
            style={{
              position: "absolute",
              top,
              left,
              width,
              maxHeight,
              backgroundColor: c.surface1,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 12,
              padding: 10,
              overflow: "hidden",
              elevation: 24,
              shadowColor: "#000",
              shadowOpacity: 0.25,
              shadowRadius: 16,
              shadowOffset: { width: 0, height: 6 },
            }}
          >
            <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
              {children}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </RNModal>
  );
}

function MobileFieldTile({ c, icon, iconTint, label, accentBorder, accessibilityLabel, onPress }: {
  c: Colors;
  icon: string;
  iconTint: string;
  label: string;
  accentBorder?: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => ({
        width: "100%",
        minHeight: 48,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 7,
        backgroundColor: pressed ? c.surface2 : c.surface1,
        borderColor: accentBorder ?? c.border,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 10,
        paddingVertical: 12,
      })}
    >
      <Icon name={icon} size={17} color={iconTint} />
      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500", flexShrink: 1 }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function InlineEditorInput({ c, value, onChangeText, placeholder, color, onSubmit, disabled, mobile }: {
  c: Colors;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  color: string;
  onSubmit: () => void;
  disabled?: boolean;
  mobile?: boolean;
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      onSubmitEditing={onSubmit}
      placeholder={placeholder}
      placeholderTextColor={c.foregroundMuted}
      autoCapitalize="none"
      autoCorrect={false}
      autoFocus
      editable={!disabled}
      returnKeyType="done"
      style={
        mobile
          ? { ...textInputStyle(c, 14), color }
          : {
              color,
              backgroundColor: "transparent",
              borderWidth: 0,
              paddingHorizontal: 0,
              paddingVertical: 8,
              fontSize: 12,
              ...(Platform.OS === "web" ? { outlineWidth: 0, outlineColor: "transparent" } : {}),
            }
      }
    />
  );
}

function EditorActions({ c, saving, left, onCancel, onApply, mobile }: {
  c: Colors;
  saving: boolean;
  left?: ReactNode;
  onCancel: () => void;
  onApply: () => void;
  mobile?: boolean;
}) {
  const size = mobile ? "sm" : "xs";
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {left}
      <View style={{ flex: 1 }} />
      <PillButton c={c} label="Cancel" variant="secondary" size={size} disabled={saving} onPress={onCancel} />
      <PillButton c={c} label="Apply" variant="primary" size={size} disabled={saving} onPress={onApply} />
    </View>
  );
}

function ChoiceRow({ c, icon, iconColor, label, description, selected, disabled, mobile, accessibilityLabel, onPress }: {
  c: Colors; icon: string; iconColor: string; label: string; description?: string;
  selected: boolean; disabled: boolean; mobile: boolean; accessibilityLabel: string; onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: mobile ? 10 : 8,
        paddingHorizontal: mobile ? 12 : 8,
        paddingVertical: mobile ? 11 : 7,
        borderRadius: mobile ? 10 : 8,
        backgroundColor: selected || pressed ? c.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={mobile ? 16 : 14} color={iconColor} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: selected ? c.foreground : c.foregroundMuted, fontSize: mobile ? 14 : 12, fontWeight: selected ? "600" : "500" }}>
          {label}
        </Text>
        {mobile && description ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{description}</Text> : null}
      </View>
      {selected ? <Icon name="Check" size={mobile ? 16 : 13} color={c.foregroundMuted} /> : null}
    </Pressable>
  );
}

function SandboxProfileField({ theme, layout, host }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";
  const { isImportedRepo } = useNewWorkspaceProjectInfo(host.id, nw.project?.id);
  const options = nw.project ? PROFILE_OPTIONS : PROFILE_OPTIONS.filter((o) => o.value !== "bot");
  const explicit = nw.metadata["paseo-msb.profile"];
  const value = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), explicit, isImportedRepo);
  const yellow = c.statusWarning ?? c.accent;
  const visual = options.find((option) => option.value === value) ?? options[0];

  const selectProfile = async (next: SandboxProfile) => {
    if (saving) return;
    setSaving(true);
    try {
      await nw.setMetadata({
        "paseo-msb.profile": next,
        ...(!LAN_ENABLED ? { "paseo-msb.lanAllow": null } : {}),
      });
      editor.close();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View ref={editor.triggerRef} collapsable={false} style={isMobile ? { flex: 1, minWidth: 0 } : undefined}>
      {isMobile ? (
        <MobileFieldTile
          c={c}
          icon={visual.icon}
          iconTint={visual.warning ? yellow : c.foregroundMuted}
          label={visual.label}
          accentBorder={visual.warning ? yellow : undefined}
          accessibilityLabel={`Sandbox profile: ${visual.label}`}
          onPress={editor.show}
        />
      ) : (
        <PillButton
          c={c}
          icon={visual.icon}
          iconTint={visual.warning ? yellow : c.foregroundMuted}
          size="xs"
          accessibilityLabel={`Sandbox profile: ${visual.label}`}
          onPress={editor.show}
        />
      )}
      {editor.open ? (
        <AnchoredEditor c={c} title="Sandbox profile" anchor={editor.anchor} sheet={isMobile} onClose={editor.dismiss}>
          {options.map((option) => {
            const selected = option.value === value;
            return (
              <ChoiceRow
                key={option.value}
                c={c}
                icon={option.icon}
                iconColor={option.warning ? yellow : selected ? c.foreground : c.foregroundMuted}
                label={option.label}
                description={option.description}
                selected={selected}
                disabled={saving}
                mobile={isMobile}
                accessibilityLabel={`${option.label}: ${option.description}`}
                onPress={() => void selectProfile(option.value)}
              />
            );
          })}
        </AnchoredEditor>
      ) : null}
    </View>
  );
}

function BranchNameField({ theme, layout }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const [draft, setDraft] = useState(nw.branch ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";

  useEffect(() => { if (!editor.open) setDraft(nw.branch ?? ""); }, [nw.branch, editor.open]);
  if (nw.isolation !== "worktree" || nw.baseRef?.type === "change-request") return null;

  const saved = nw.branch ?? "";
  const custom = saved.trim().length > 0;
  const normalized = sanitizeBranchName(draft);
  const invalidMsg = draft.trim() === "HEAD" ? "'HEAD' is reserved by Git." : "Use at least one letter, digit, '.', '_' or '-'.";
  const yellow = c.statusWarning ?? c.accent;
  const showEditor = () => {
    setDraft(nw.branch ?? "");
    setErr(null);
    editor.show();
  };
  const apply = async () => {
    if (saving) return;
    if (draft.trim() && !normalized) { setErr(invalidMsg); return; }
    setSaving(true);
    setErr(null);
    try {
      await nw.setBranch(normalized || null);
      editor.close();
    } catch (error) {
      setErr(errMsg(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View ref={editor.triggerRef} collapsable={false} style={isMobile ? { flex: 1, minWidth: 0 } : undefined}>
      {isMobile ? (
        <MobileFieldTile
          c={c}
          icon="Pencil"
          iconTint={custom ? yellow : c.foregroundMuted}
          label={custom ? saved : "Branch"}
          accentBorder={custom ? yellow : undefined}
          accessibilityLabel={custom ? `Branch off name: ${saved}` : "Name the Branch off branch"}
          onPress={showEditor}
        />
      ) : (
        <PillButton
          c={c}
          icon="Pencil"
          iconTint={custom ? yellow : c.foregroundMuted}
          size="xs"
          accessibilityLabel={custom ? `Branch off name: ${saved}` : "Name the Branch off branch"}
          onPress={showEditor}
        />
      )}
      {editor.open ? (
        <AnchoredEditor c={c} title="Branch name" anchor={editor.anchor} sheet={isMobile} onClose={editor.dismiss}>
          <InlineEditorInput
            c={c}
            value={draft}
            onChangeText={(value) => { setDraft(value); if (err) setErr(null); }}
            onSubmit={() => void apply()}
            placeholder="Branch off name (empty = auto)"
            color={normalized ? yellow : c.foreground}
            disabled={saving}
            mobile={isMobile}
          />
          {draft.trim() && normalized !== draft.trim() ? (
            <Text style={{ color: c.foregroundMuted, fontSize: isMobile ? 12 : 11 }}>{normalized ? `Branch: ${normalized}` : invalidMsg}</Text>
          ) : null}
          {err ? <Text style={{ color: c.statusDanger, fontSize: isMobile ? 12 : 11 }}>{err}</Text> : null}
          <EditorActions c={c} saving={saving} mobile={isMobile} onCancel={editor.dismiss} onApply={() => void apply()} />
        </AnchoredEditor>
      ) : null}
    </View>
  );
}

function NetworkPolicyFields({
  c,
  internet,
  lanDraft,
  lanErr,
  forgeAccess,
  hasForge,
  availableSecrets,
  selectedSecrets,
  secretsLoaded,
  secretsError,
  disabled,
  mobile,
  onInternetChange,
  onLanChange,
  onLanSubmit,
  onForgeChange,
  onSecretsChange,
}: {
  c: Colors;
  internet: InternetPolicy;
  lanDraft: string;
  lanErr: string | null;
  forgeAccess: boolean;
  hasForge: boolean;
  availableSecrets: readonly SecretMetadata[];
  selectedSecrets: readonly string[];
  secretsLoaded: boolean;
  secretsError?: boolean;
  disabled: boolean;
  mobile: boolean;
  onInternetChange: (next: InternetPolicy) => void;
  onLanChange: (next: string) => void;
  onLanSubmit: () => void;
  onForgeChange: (next: boolean) => void;
  onSecretsChange: (next: string[]) => void;
}) {
  const yellow = c.statusWarning ?? c.accent;
  const btnSize = mobile ? "sm" : "xs";
  const labelSize = mobile ? 12 : 11;
  const note = internetPolicyNote(internet, hasForge && forgeAccess);
  const lanTrim = lanDraft.trim();
  const lanPreset = lanTrim === "" ? "deny" : lanTrim.toLowerCase() === "private" ? "private" : "custom";
  const [customLanOpen, setCustomLanOpen] = useState(lanPreset === "custom");
  const showCustomInput = customLanOpen || lanPreset === "custom" || Boolean(lanErr);
  const [secretsExpanded, setSecretsExpanded] = useState(selectedSecrets.length > 0);
  const showSecretsControl = availableSecrets.length > 0 || selectedSecrets.length > 0 || Boolean(secretsError);
  const secretsSwitchOn = secretsExpanded || selectedSecrets.length > 0;
  const availableNames = useMemo(() => new Set(availableSecrets.map((s) => s.name)), [availableSecrets]);
  const deletedSelected = useMemo(
    () => (secretsLoaded ? selectedSecrets.filter((n) => !availableNames.has(n)) : []),
    [secretsLoaded, selectedSecrets, availableNames],
  );

  const handleSecretsSwitch = (next: boolean) => {
    if (next) {
      setSecretsExpanded(true);
      if (selectedSecrets.length === 0 && availableSecrets.length === 1) {
        onSecretsChange([availableSecrets[0].name]);
      }
    } else {
      setSecretsExpanded(false);
      if (selectedSecrets.length > 0) onSecretsChange([]);
    }
  };

  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 6 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: labelSize, fontWeight: "500" }}>Internet</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {INTERNET_OPTIONS.map((opt) => (
            <PillButton
              key={opt.value}
              c={c}
              label={opt.label}
              variant={internet === opt.value ? "primary" : "outline"}
              size={btnSize}
              disabled={disabled}
              onPress={() => onInternetChange(opt.value)}
            />
          ))}
        </View>
        {note ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{note}</Text> : null}
      </View>

      {LAN_ENABLED ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: labelSize, fontWeight: "500" }}>LAN</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <PillButton
              c={c}
              label="Deny"
              variant={!showCustomInput && lanPreset === "deny" ? "primary" : "outline"}
              size={btnSize}
              disabled={disabled}
              onPress={() => { setCustomLanOpen(false); onLanChange(""); }}
            />
            <PillButton
              c={c}
              label="Private"
              variant={!showCustomInput && lanPreset === "private" ? "primary" : "outline"}
              size={btnSize}
              disabled={disabled}
              onPress={() => { setCustomLanOpen(false); onLanChange("private"); }}
            />
            <PillButton
              c={c}
              label="Custom"
              variant={showCustomInput ? "primary" : "outline"}
              size={btnSize}
              disabled={disabled}
              onPress={() => setCustomLanOpen(true)}
            />
          </View>
          {showCustomInput ? (
            <TextInput
              value={lanDraft}
              onChangeText={onLanChange}
              onSubmitEditing={onLanSubmit}
              placeholder="IP/CIDR[:proto[:port]]"
              placeholderTextColor={c.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={customLanOpen && lanPreset !== "custom"}
              editable={!disabled}
              returnKeyType="done"
              style={{ ...textInputStyle(c, mobile ? 13 : 12), color: lanErr ? c.statusDanger : lanTrim ? yellow : c.foreground }}
            />
          ) : null}
          {lanErr ? <Text style={{ color: c.statusDanger, fontSize: labelSize }}>{lanErr}</Text> : null}
        </View>
      ) : null}

      {hasForge || showSecretsControl ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            {hasForge ? (
              <CompactSwitch
                c={c}
                label="Forge"
                value={forgeAccess}
                disabled={disabled}
                onValueChange={onForgeChange}
              />
            ) : null}
            {showSecretsControl ? (
              <CompactSwitch
                c={c}
                label="API secrets"
                icon="KeyRound"
                iconTint={selectedSecrets.length > 0 ? yellow : c.foregroundMuted}
                value={secretsSwitchOn}
                disabled={disabled}
                onValueChange={handleSecretsSwitch}
              />
            ) : null}
          </View>
          {hasForge && !forgeAccess ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              Blocks git push/pull and forge API access.
            </Text>
          ) : null}
          {secretsError && !secretsSwitchOn && availableSecrets.length === 0 ? (
            <Text style={{ color: c.statusDanger, fontSize: 11 }}>
              Could not load secrets catalog.
            </Text>
          ) : null}
          {showSecretsControl && secretsSwitchOn ? (
            <View style={{ gap: 5 }}>
              {secretsLoaded && availableSecrets.length > 1 && selectedSecrets.length === 0 ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  Select at least one secret to attach.
                </Text>
              ) : null}
              {!secretsLoaded && availableSecrets.length === 0 ? (
                <Text style={{ color: secretsError ? c.statusDanger : c.foregroundMuted, fontSize: 11 }}>
                  {secretsError ? "Could not load secrets catalog." : "Loading secrets…"}
                  {selectedSecrets.length > 0 ? ` (${selectedSecrets.join(", ")})` : ""}
                </Text>
              ) : null}
              {availableSecrets.map((sec) => {
                const checked = selectedSecrets.includes(sec.name);
                return (
                  <Pressable
                    key={sec.name}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    disabled={disabled}
                    onPress={() => onSecretsChange(toggleSecretSelection(selectedSecrets, sec.name, availableSecrets))}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: checked ? c.accent : c.border,
                      backgroundColor: checked || pressed ? c.surface2 : c.surface1,
                      opacity: disabled ? 0.45 : 1,
                    })}
                  >
                    <Icon name={checked ? "CheckSquare" : "Square"} size={14} color={checked ? c.accent : c.foregroundMuted} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
                          {sec.name}
                        </Text>
                        <Text style={{ color: c.foregroundMuted, fontSize: 11, flexShrink: 1 }} numberOfLines={1}>
                          {sec.env}
                        </Text>
                      </View>
                      <Text style={{ color: c.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
                        {formatSecretEndpoint(sec.hosts, sec.port)}{sec.description ? ` · ${sec.description}` : ""}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              {deletedSelected.map((name) => (
                <Pressable
                  key={`deleted-${name}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: true }}
                  disabled={disabled}
                  onPress={() => onSecretsChange(selectedSecrets.filter((n) => n !== name))}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: c.statusDanger,
                    backgroundColor: c.surface1,
                  }}
                >
                  <Text style={{ color: c.statusDanger, fontSize: 12, fontWeight: "500" }} numberOfLines={1}>
                    {name} (deleted — tap to remove)
                  </Text>
                  <Icon name="X" size={13} color={c.statusDanger} />
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function NetworkPolicyField({ theme, layout, host }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const { loaded: projectLoaded, isImportedRepo, hasDeclaredForge } = useNewWorkspaceProjectInfo(host.id, nw.project?.id);
  const secretsQuery = useDevboxSecrets(host.id);
  const availableSecrets = secretsQuery.data?.secrets ?? [];
  const profile = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), nw.metadata["paseo-msb.profile"], isImportedRepo);
  const hasForge = profile !== "bot" && hasDeclaredForge;
  const currentInternet = parseInternetPolicy(nw.metadata["paseo-msb.internet"]);
  const rawForgeAccess = nw.metadata["paseo-msb.forgeAccess"];
  const currentForgeAccess = hasForge ? rawForgeAccess !== false : true;
  const rawRules = nw.metadata["paseo-msb.lanAllow"];
  const currentRules =
    LAN_ENABLED && Array.isArray(rawRules) && rawRules.every((r) => typeof r === "string") && rawRules.length > 0
      ? (rawRules as string[])
      : [];
  const rawSecrets = nw.metadata["paseo-msb.secrets"];
  const currentSecrets =
    Array.isArray(rawSecrets) && rawSecrets.every((s) => typeof s === "string") && rawSecrets.length > 0
      ? (rawSecrets as string[])
      : [];

  const [internetDraft, setInternetDraft] = useState<InternetPolicy>(currentInternet);
  const [lanDraft, setLanDraft] = useState("");
  const [forgeDraft, setForgeDraft] = useState<boolean>(currentForgeAccess);
  const [secretsDraft, setSecretsDraft] = useState<string[]>(currentSecrets);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const forgeTouchedRef = useRef(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";

  useEffect(() => {
    if (editor.open && projectLoaded && !forgeTouchedRef.current) {
      setForgeDraft(hasForge ? rawForgeAccess !== false : true);
    }
  }, [editor.open, projectLoaded, hasForge, rawForgeAccess]);

  const hasLan = currentRules.length > 0;
  const hasSecrets = currentSecrets.length > 0;
  const summaryHasForge = projectLoaded ? hasForge : rawForgeAccess === false;
  const summaryForgeAccess = projectLoaded ? currentForgeAccess : rawForgeAccess !== false;
  const restricted = currentInternet !== "allow" || (summaryHasForge && !summaryForgeAccess);
  const customized = hasLan || hasSecrets || restricted;
  const yellow = c.statusWarning ?? c.accent;
  const icon = currentInternet === "deny" && !hasLan && !hasSecrets ? "WifiOff" : "Network";
  const iconTint = hasLan || hasSecrets ? yellow : restricted ? c.accent : c.foregroundMuted;
  const accentBorder = hasLan || hasSecrets ? yellow : restricted ? c.accent : undefined;
  const fullSummary = formatNetworkSummary(currentInternet, currentRules, summaryForgeAccess, summaryHasForge, false, currentSecrets.length);
  const compactSummary = formatNetworkSummary(currentInternet, currentRules, summaryForgeAccess, summaryHasForge, true, currentSecrets.length);

  const showEditor = () => {
    setInternetDraft(currentInternet);
    setLanDraft(currentRules.join(", "));
    setForgeDraft(hasForge ? rawForgeAccess !== false : true);
    setSecretsDraft(currentSecrets);
    forgeTouchedRef.current = false;
    setErr(null);
    editor.show();
  };

  const apply = async () => {
    if (saving) return;
    const trimmed = lanDraft.trim();
    const parsed = LAN_ENABLED && trimmed ? parseLanRules(trimmed) : [];
    if (parsed.length > 0) {
      const problem = validateLanRules(parsed);
      if (problem) { setErr(problem); return; }
    }
    const validNames = new Set(availableSecrets.map((s) => s.name));
    const finalSecrets = secretsQuery.isSuccess ? secretsDraft.filter((n) => validNames.has(n)) : secretsDraft;
    setSaving(true);
    setErr(null);
    try {
      await nw.setMetadata({
        "paseo-msb.internet": internetDraft === "allow" ? null : internetDraft,
        "paseo-msb.lanAllow": parsed.length > 0 ? parsed : null,
        "paseo-msb.secrets": finalSecrets.length > 0 ? finalSecrets : null,
        ...(projectLoaded
          ? { "paseo-msb.forgeAccess": hasForge && !forgeDraft ? false : null }
          : {}),
      });
      editor.close();
    } catch (error) {
      setErr(errMsg(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View ref={editor.triggerRef} collapsable={false} style={isMobile ? { flex: 1, minWidth: 0 } : undefined}>
      {isMobile ? (
        <MobileFieldTile
          c={c}
          icon={icon}
          iconTint={iconTint}
          label={compactSummary}
          accentBorder={accentBorder}
          accessibilityLabel={`Network: ${fullSummary}`}
          onPress={showEditor}
        />
      ) : (
        <PillButton
          c={c}
          icon={icon}
          label={customized ? compactSummary : undefined}
          iconTint={iconTint}
          size="xs"
          accessibilityLabel={`Network: ${fullSummary}`}
          onPress={showEditor}
        />
      )}
      {editor.open ? (
        <AnchoredEditor c={c} title="Network" anchor={editor.anchor} sheet={isMobile} onClose={editor.dismiss}>
          <View style={{ gap: 10 }}>
            <NetworkPolicyFields
              c={c}
              internet={internetDraft}
              lanDraft={lanDraft}
              lanErr={err}
              forgeAccess={forgeDraft}
              hasForge={projectLoaded && hasForge}
              availableSecrets={availableSecrets}
              selectedSecrets={secretsDraft}
              secretsLoaded={secretsQuery.isSuccess}
              secretsError={secretsQuery.isError}
              disabled={saving}
              mobile={isMobile}
              onInternetChange={setInternetDraft}
              onLanChange={(value) => { setLanDraft(value); if (err) setErr(null); }}
              onLanSubmit={() => void apply()}
              onForgeChange={(next) => { forgeTouchedRef.current = true; setForgeDraft(next); }}
              onSecretsChange={setSecretsDraft}
            />
            <EditorActions c={c} saving={saving} mobile={isMobile} onCancel={editor.dismiss} onApply={() => void apply()} />
          </View>
        </AnchoredEditor>
      ) : null}
    </View>
  );
}

function MemoryLimitField({ theme, layout, host }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";
  const { isImportedRepo } = useNewWorkspaceProjectInfo(host.id, nw.project?.id);
  const profile = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), nw.metadata["paseo-msb.profile"], isImportedRepo);
  const raw = nw.metadata["paseo-msb.memoryGb"];
  const validRaw = typeof raw === "number" && WORKER_MEMORY_PRESETS_GB.includes(raw) ? raw : undefined;
  const value = validRaw ?? WORKER_MEMORY_DEFAULT_GB;
  const custom = value !== WORKER_MEMORY_DEFAULT_GB;
  if (profile === "bot" || WORKER_MEMORY_PRESETS_GB.length <= 1) return null;

  const yellow = c.statusWarning ?? c.accent;
  const selectMemory = async (gb: number) => {
    if (saving) return;
    setSaving(true);
    try {
      await nw.setMetadata({ "paseo-msb.memoryGb": gb === WORKER_MEMORY_DEFAULT_GB ? null : gb });
      editor.close();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View ref={editor.triggerRef} collapsable={false} style={isMobile ? { flex: 1, minWidth: 0 } : undefined}>
      {isMobile ? (
        <MobileFieldTile
          c={c}
          icon="Cpu"
          iconTint={custom ? yellow : c.foregroundMuted}
          label={`${value}G`}
          accentBorder={custom ? yellow : undefined}
          accessibilityLabel={`MicroVM RAM: ${value} GB`}
          onPress={editor.show}
        />
      ) : (
        <PillButton
          c={c}
          icon="Cpu"
          label={`${value}G`}
          iconTint={custom ? yellow : c.foregroundMuted}
          size="xs"
          accessibilityLabel={`MicroVM RAM: ${value} GB`}
          onPress={editor.show}
        />
      )}
      {editor.open ? (
        <AnchoredEditor c={c} title="MicroVM RAM" anchor={editor.anchor} sheet={isMobile} onClose={editor.dismiss}>
          {WORKER_MEMORY_PRESETS_GB.map((gb) => {
            const selected = gb === value;
            const label = `${gb} GB${gb === WORKER_MEMORY_DEFAULT_GB ? " (default)" : ""}`;
            return (
              <ChoiceRow
                key={gb}
                c={c}
                icon="Cpu"
                iconColor={gb !== WORKER_MEMORY_DEFAULT_GB && selected ? yellow : selected ? c.foreground : c.foregroundMuted}
                label={label}
                selected={selected}
                disabled={saving}
                mobile={isMobile}
                accessibilityLabel={label}
                onPress={() => void selectMemory(gb)}
              />
            );
          })}
        </AnchoredEditor>
      ) : null}
    </View>
  );
}

// Group sandbox controls in one row so mobile displays labeled tiles side by side instead of stacked thin bars.
function SandboxControlsField(props: PluginNewWorkspaceItemProps) {
  const nw = useNewWorkspace();
  const isMobile = props.layout.compact || props.layout.platform !== "web";
  const explicit = nw.metadata["paseo-msb.profile"];
  const { loaded: projectLoaded, isImportedRepo, hasDeclaredForge } = useNewWorkspaceProjectInfo(props.host.id, nw.project?.id);
  const profile = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), explicit, isImportedRepo);
  const rawMem = nw.metadata["paseo-msb.memoryGb"];
  const hasForge = profile !== "bot" && hasDeclaredForge;
  const staleProfile = projectLoaded && explicit !== undefined && explicit !== null && explicit !== profile;
  const staleLan = !LAN_ENABLED && nw.metadata["paseo-msb.lanAllow"] !== undefined && nw.metadata["paseo-msb.lanAllow"] !== null;
  const staleMem = projectLoaded && rawMem !== undefined && rawMem !== null && (profile === "bot" || WORKER_MEMORY_PRESETS_GB.length <= 1 || typeof rawMem !== "number" || !WORKER_MEMORY_PRESETS_GB.includes(rawMem));
  const staleForge = projectLoaded && !hasForge && nw.metadata["paseo-msb.forgeAccess"] !== undefined && nw.metadata["paseo-msb.forgeAccess"] !== null;

  useEffect(() => {
    if (!staleProfile && !staleLan && !staleMem && !staleForge) return;
    void nw.setMetadata({
      ...(staleProfile ? { "paseo-msb.profile": null } : {}),
      ...(staleLan ? { "paseo-msb.lanAllow": null } : {}),
      ...(staleMem ? { "paseo-msb.memoryGb": null } : {}),
      ...(staleForge ? { "paseo-msb.forgeAccess": null } : {}),
    }).catch(() => {});
  }, [nw.setMetadata, staleProfile, staleLan, staleMem, staleForge]);

  return (
    <View style={{ flexDirection: "row", alignItems: isMobile ? "stretch" : "center", gap: isMobile ? 8 : 6 }}>
      <BranchNameField {...props} />
      <SandboxProfileField {...props} />
      <MemoryLimitField {...props} />
      <NetworkPolicyField {...props} />
    </View>
  );
}

function AskQuestionsToggle() {
  const composer = useComposer();
  const provider = composer.agent.provider;
  // Pi loads `--extension` only at process launch; hide on running agents and non-Pi providers.
  if (composer.context === "agent" || (provider !== "pi" && !provider?.startsWith("pi/"))) return null;
  const enabled = composer.agent.metadata["paseo-msb.askQuestions"] !== false;
  return (
    <Toggle
      title="Ask questions"
      icon="HelpCircle"
      value={enabled}
      onValueChange={({ value }) => composer.setMetadata({ "paseo-msb.askQuestions": value ? null : false })}
    />
  );
}

type BadgeSpec = { icon: string; label: string; tone: "info" | "warning" | "muted" | "danger"; a11y: string };

function buildBadgeSpec(mode: SandboxProfile | "host", internet: InternetPolicy, hasLan: boolean, hasForge: boolean, forgeOff: boolean): BadgeSpec {
  if (mode === "host") {
    return { icon: "AlertTriangle", label: "HOST", tone: "danger", a11y: "Unisolated host workspace (blocked)" };
  }
  const baseLabel = mode === "bot" ? "BOT" : mode === "full" ? "FULL" : "WORKER";
  const baseName = mode === "bot" ? "Bot" : mode === "full" ? "Full Access" : "Worker";
  const suffix = hasLan
    ? (internet === "deny" ? (hasForge && !forgeOff ? " · LAN ONLY · FORGE" : " · LAN ONLY") : internet === "inference" ? " · INFER · LAN" : " · LAN")
    : (internet === "deny" ? (hasForge && !forgeOff ? " · OFFLINE · FORGE" : " · OFFLINE") : internet === "inference" ? " · INFER" : "");
  const a11yNet = hasLan
    ? (internet === "deny" ? " (LAN only, no internet)" : internet === "inference" ? " (inference-only internet + LAN)" : " with LAN access")
    : (internet === "deny" ? " (offline)" : internet === "inference" ? " (inference-only internet)" : "");
  const a11yForge = !hasForge ? "" : forgeOff ? ", forge blocked" : internet === "deny" ? ", forge allowed" : "";
  const icon = mode === "bot"
    ? "Bot"
    : mode === "full"
      ? "ShieldAlert"
      : hasLan
        ? "Network"
        : internet === "deny"
          ? "WifiOff"
          : "Shield";
  const tone: BadgeSpec["tone"] = hasLan || mode === "full"
    ? "warning"
    : mode === "bot" || internet !== "allow"
      ? "info"
      : "muted";
  return { icon, label: `${baseLabel}${suffix}`, tone, a11y: `${baseName} microVM${a11yNet}${a11yForge}` };
}

function SandboxProfileBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const key = useWorkspace(workspaceId, (workspace) => {
    const directory = workspace.directory;
    if (!directory) return null;
    const msb = workspace.metadata?.["paseo-msb"];
    const obj = msb && typeof msb === "object" && !Array.isArray(msb)
      ? (msb as { mode?: unknown; lanAllow?: unknown; internet?: unknown; forgeAccess?: unknown; hasForge?: unknown; repo?: unknown })
      : null;
    const mode = typeof obj?.mode === "string" ? obj.mode : null;
    const hasLan = Array.isArray(obj?.lanAllow) && obj.lanAllow.length > 0;
    const internet = parseInternetPolicy(obj?.internet);
    const repo = typeof obj?.repo === "string" ? obj.repo : "";
    const isScratch = repo === "_scratch/ws" || directory.startsWith(`${WORK_PREFIX}_scratch/`);
    const hasForge = typeof obj?.hasForge === "boolean"
      ? (obj.hasForge ? 1 : 0)
      : (!isScratch && mode !== "bot" && !isBotPath(directory) ? 1 : 0);
    const forgeOff = hasForge && obj?.forgeAccess === false ? 1 : 0;
    if (mode === "bot" || isBotPath(directory)) return `bot:${internet}:${hasLan ? 1 : 0}:0:0`;
    if (mode === "full") return `full:${internet}:${hasLan ? 1 : 0}:${hasForge}:${forgeOff}`;
    if (mode === "worker") return `worker:${internet}:${hasLan ? 1 : 0}:${hasForge}:${forgeOff}`;
    if (directory.startsWith(WORK_PREFIX)) {
      const slug = workSlug(directory);
      return slug.startsWith("wfull") ? `full:allow:0:${hasForge}:0` : slug.startsWith("wlan") ? `worker:allow:1:${hasForge}:0` : `worker:allow:0:${hasForge}:0`;
    }
    return "host:allow:0:0:0";
  });
  if (!key) return null;
  const [rawMode, rawNet, rawLan, rawHasForge, rawForgeOff] = key.split(":");
  const spec = buildBadgeSpec(
    rawMode as SandboxProfile | "host",
    parseInternetPolicy(rawNet),
    rawLan === "1",
    rawHasForge === "1",
    rawForgeOff === "1",
  );
  return <WorkspaceRowBadge icon={spec.icon} label={spec.label} tone={spec.tone} accessibilityLabel={spec.a11y} />;
}

function WorkspaceApprovalFooter({ agentId, host, theme }: PluginChatFooterItemProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listRequests = useRpc(listWorkspaceApprovalsRpc);
  const resolveRequest = useRpc(resolveWorkspaceApprovalRpc);
  const canRequestWorkspace = Boolean(useAgent(agentId, (a) => isBotPath(a?.cwd) || isFullPath(a?.cwd)));
  const [lanDrafts, setLanDrafts] = useState<Record<string, string>>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const query = useQuery({
    queryKey: ["devbox-approval-requests", host.id, agentId],
    queryFn: () => listRequests({ agentId }),
    enabled: canRequestWorkspace,
    refetchInterval: 2_000,
  });

  const decideMut = useMutation({
    mutationFn: (payload: { id: string; approved: boolean; lanAllow?: string[]; secrets?: string[] }) => resolveRequest(payload),
    onSuccess: (res, vars) => {
      setErrors(({ [vars.id]: _drop, ...rest }) => rest);
      setLanDrafts(({ [vars.id]: _drop, ...rest }) => rest);
      setSecretDrafts(({ [vars.id]: _drop, ...rest }) => rest);
      if (!vars.approved) {
        toast.show("Denied workspace request", { variant: "info" });
      } else {
        const parts = [
          ...(res.lanAllow?.length ? [`LAN: ${res.lanAllow.join(", ")}`] : []),
          ...(res.secrets?.length ? [`Secrets: ${res.secrets.join(", ")}`] : []),
        ];
        toast.show(parts.length ? `Approved (${parts.join(" · ")})` : "Workspace approved", { variant: "success" });
      }
      void queryClient.invalidateQueries({ queryKey: ["devbox-approval-requests", host.id, agentId] });
    },
    onError: (err, vars) => setErrors((prev) => ({ ...prev, [vars.id]: errMsg(err) })),
  });

  const requests = query.data?.requests ?? [];
  if (requests.length === 0) return null;

  const handleApprove = (req: WorkspaceApprovalRequest) => {
    let lanAllow: string[] | undefined;
    if (req.proposedLanAllow.length > 0) {
      const parsed = parseLanRules(lanDrafts[req.id] ?? req.proposedLanAllow.join(", "));
      const problem = validateLanRules(parsed);
      if (problem) { setErrors((prev) => ({ ...prev, [req.id]: problem })); return; }
      lanAllow = parsed;
    }
    const secrets = req.proposedSecrets.length > 0
      ? (secretDrafts[req.id] ?? req.proposedSecrets.map((s) => s.name))
      : undefined;
    if (req.proposedSecrets.length > 0 && (!secrets || secrets.length === 0)) {
      setErrors((prev) => ({ ...prev, [req.id]: "Select at least one secret to approve (or Deny)." }));
      return;
    }
    decideMut.mutate({ id: req.id, approved: true, ...(lanAllow ? { lanAllow } : {}), ...(secrets !== undefined ? { secrets } : {}) });
  };

  return (
    <View style={{ gap: 8, paddingHorizontal: 12, paddingBottom: 8 }}>
      {requests.map((req) => {
        const hasLan = req.proposedLanAllow.length > 0;
        const hasSecrets = req.proposedSecrets.length > 0;
        const lanValue = lanDrafts[req.id] ?? req.proposedLanAllow.join(", ");
        const selectedSecs = secretDrafts[req.id] ?? req.proposedSecrets.map((s) => s.name);
        const err = errors[req.id];
        const headerIcon = hasLan && hasSecrets ? "ShieldAlert" : hasSecrets ? "KeyRound" : "Network";
        const headerTitle = hasLan && hasSecrets
          ? "Workspace access approval"
          : hasSecrets
            ? "API secrets approval"
            : "LAN workspace approval";
        const yellow = c.statusWarning ?? c.accent;
        const netBadges = [
          ...(req.internet && req.internet !== "allow" ? [req.internet === "deny" ? "Offline" : "Inference"] : []),
          ...(req.forgeAccess === false ? ["Forge off"] : []),
        ];
        return (
          <View key={req.id} style={{ ...cardStyle(c, yellow), borderRadius: 12, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                <Icon name={headerIcon} size={15} color={yellow} />
                <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{headerTitle}</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
                  {req.project}{req.branch ? ` · ${req.branch}` : ""}
                </Text>
                {req.memoryGb && req.memoryGb !== WORKER_MEMORY_DEFAULT_GB ? (
                  <Text style={{ color: yellow, fontSize: 12, fontWeight: "600", flexShrink: 0 }}>
                    {req.memoryGb}G
                  </Text>
                ) : null}
              </View>
            </View>
            <Text style={{ color: c.foreground, fontSize: 13 }}>{req.reason}</Text>
            {netBadges.length > 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>Policy: {netBadges.join(" · ")}</Text>
            ) : null}
            {hasLan ? (
              <View style={{ gap: 4 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
                  Allowed LAN rules (editable before approval)
                </Text>
                <TextInput
                  value={lanValue}
                  onChangeText={(text) => {
                    setLanDrafts((prev) => ({ ...prev, [req.id]: text }));
                    if (err) setErrors(({ [req.id]: _drop, ...rest }) => rest);
                  }}
                  placeholder="private, 10.1.1.1:tcp:22, 10.1.1.2:icmp"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={textInputStyle(c)}
                />
              </View>
            ) : null}
            {hasSecrets ? (
              <View style={{ gap: 6 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
                  API secrets (opens outbound HTTPS to listed hosts)
                </Text>
                <View style={{ gap: 5 }}>
                  {req.proposedSecrets.map((sec) => {
                    const checked = selectedSecs.includes(sec.name);
                    const endpoints = sec.hosts.map((h) => (sec.port !== 443 ? `${h}:${sec.port}` : h)).join(", ");
                    return (
                      <Pressable
                        key={sec.name}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked }}
                        disabled={decideMut.isPending}
                        onPress={() => {
                          const next = toggleSecretSelection(selectedSecs, sec.name, req.proposedSecrets);
                          setSecretDrafts((prev) => ({ ...prev, [req.id]: next }));
                          if (err) setErrors(({ [req.id]: _drop, ...rest }) => rest);
                        }}
                        style={{
                          flexDirection: "row",
                          alignItems: "flex-start",
                          gap: 8,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: checked ? c.accent : c.border,
                          backgroundColor: checked ? c.surface2 : c.surface0,
                        }}
                      >
                        <View style={{ paddingTop: 2 }}>
                          <Icon name={checked ? "CheckSquare" : "Square"} size={14} color={checked ? c.accent : c.foregroundMuted} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                            <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>
                              {sec.name}
                            </Text>
                            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                              {sec.env}
                            </Text>
                          </View>
                          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                            {endpoints}{sec.description ? ` · ${sec.description}` : ""}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
            {err ? <Text style={{ color: c.statusDanger, fontSize: 12 }}>{err}</Text> : null}
            <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
              <PillButton c={c} label="Deny" variant="secondary" size="xs" disabled={decideMut.isPending} onPress={() => decideMut.mutate({ id: req.id, approved: false })} />
              <PillButton c={c} label="Approve & create" variant="primary" size="xs" disabled={decideMut.isPending || (hasSecrets && selectedSecs.length === 0)} onPress={() => handleApprove(req)} />
            </View>
          </View>
        );
      })}
    </View>
  );
}

const portsQueryKey = (hostId: string, workspaceId: string) => ["devbox-ports", hostId, workspaceId] as const;

function PortsHeaderIcon({ theme, host, workspaceId, size, color }: PluginButtonIconProps) {
  const listPorts = useRpc(listPortsRpc);
  const query = useQuery({
    queryKey: portsQueryKey(host.id, workspaceId),
    queryFn: () => listPorts({ workspaceId }),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const active = (query.data?.forwards.length ?? 0) > 0;
  return <Icon name="Globe" size={size} color={active ? (theme.colors.statusWarning ?? theme.colors.accent) : color} />;
}

function PortsPopover({ workspaceId, host, theme, layout, navigation, close }: PluginButtonContentProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listPorts = useRpc(listPortsRpc);
  const startPortForward = useRpc(startPortForwardRpc);
  const stopPortForward = useRpc(stopPortForwardRpc);
  const [portInput, setPortInput] = useState("3000");

  const queryKey = portsQueryKey(host.id, workspaceId);
  const query = useQuery({
    queryKey,
    queryFn: () => listPorts({ workspaceId }),
    refetchOnMount: "always",
    refetchInterval: 5_000,
  });

  const startMut = useMutation({
    mutationFn: (guestPort: number) => startPortForward({ workspaceId, guestPort }),
    onSuccess: ({ forward }) => {
      toast.show(`Forwarding :${forward.guestPort} → ${forward.externalUrl ?? forward.url}`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const stopMut = useMutation({
    mutationFn: (id: string) => stopPortForward({ id }),
    onSuccess: () => {
      toast.show("Port forward stopped", { variant: "info" });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const launchPort = (port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) { toast.error("Port must be between 1 and 65535."); return; }
    startMut.mutate(port);
  };

  const forwards = query.data?.forwards ?? [];
  const popoverWidthStyle = layout.compact ? undefined : { width: 340 };

  return (
    <View style={{ flex: 1, minHeight: 0, ...popoverWidthStyle }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 10 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Globe" size={15} color={c.foreground} />
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Ports</Text>
          </View>
          {forwards.length > 0 ? (
            <View style={{ backgroundColor: c.surface2, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text style={{ color: c.statusWarning ?? c.accent, fontSize: 11, fontWeight: "600" }}>
                {forwards.length} active
              </Text>
            </View>
          ) : null}
        </View>

        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <View style={{ flex: 1 }}>
              <TextInput
                value={portInput}
                onChangeText={setPortInput}
                onSubmitEditing={() => {
                  const raw = portInput.trim();
                  if (!startMut.isPending && raw) launchPort(Number(raw));
                }}
                placeholder="3000"
                placeholderTextColor={c.foregroundMuted}
                keyboardType="numeric"
                returnKeyType="done"
                style={textInputStyle(c, 12)}
              />
            </View>
            <PillButton
              c={c}
              icon="Play"
              label={startMut.isPending ? "Starting…" : "Forward"}
              variant="primary"
              size="sm"
              disabled={startMut.isPending}
              onPress={() => launchPort(Number(portInput.trim()))}
            />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {COMMON_FORWARD_PORTS.map((p) => (
              <PillButton
                key={p}
                c={c}
                label={`:${p}`}
                variant="surface"
                size="xs"
                disabled={startMut.isPending}
                onPress={() => { setPortInput(String(p)); launchPort(p); }}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: 8 }}>
          {forwards.length === 0 ? (
            <View style={{ ...cardStyle(c), padding: 10 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {query.isLoading ? "Loading forwarded ports…" : "Forward a microVM HTTP port above."}
              </Text>
            </View>
          ) : (
            forwards.map((item) => {
              const displayUrl = item.externalUrl ?? item.url;
              return (
                <View key={item.id} style={{ ...cardStyle(c), padding: 10, gap: 8 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
                        {displayUrl}
                      </Text>
                      <PillButton
                        c={c}
                        icon="Copy"
                        variant="outline"
                        size="xs"
                        accessibilityLabel={`Copy ${displayUrl}`}
                        onPress={async () => {
                          try { await copyText(displayUrl); toast.show(`Copied ${displayUrl}`, { variant: "info" }); }
                          catch { toast.error("Could not copy URL"); }
                        }}
                      />
                    </View>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11, flexShrink: 0 }}>guest :{item.guestPort}</Text>
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {navigation?.openBrowser ? (
                      <PillButton
                        c={c}
                        icon="Globe"
                        label="Open"
                        accessibilityLabel="Open in Paseo Browser"
                        variant="primary"
                        size="xs"
                        onPress={() => {
                          navigation.openBrowser?.({ url: item.url, workspaceId, serverId: host.id });
                          close();
                        }}
                      />
                    ) : null}
                    {item.externalUrl ? (
                      <PillButton
                        c={c}
                        icon="ExternalLink"
                        label="Browser"
                        accessibilityLabel="Open in system browser"
                        variant="secondary"
                        size="xs"
                        onPress={() => {
                          try {
                            void Linking.openURL(item.externalUrl!)
                              .then(() => close())
                              .catch(() => toast.error("Could not open external URL"));
                          } catch {
                            toast.error("Could not open external URL");
                          }
                        }}
                      />
                    ) : null}
                    <PillButton
                      c={c}
                      icon="Square"
                      label="Stop"
                      variant="dangerText"
                      size="xs"
                      disabled={stopMut.isPending}
                      onPress={() => stopMut.mutate(item.id)}
                    />
                  </View>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function ProjectsSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="FolderGit2"
      active={currentScreen?.screenId === "projects"}
      onPress={() => openScreen({ screenId: "projects" })}
    />
  );
}

function SecretsSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="KeyRound"
      active={currentScreen?.screenId === "secrets"}
      onPress={() => openScreen({ screenId: "secrets" })}
    />
  );
}

function SecretsScreen({ theme, host, layout }: PluginScreenProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const upsertSecret = useRpc(upsertSecretRpc);
  const deleteSecret = useRpc(deleteSecretRpc);
  const listForges = useRpc(listForgeCredentialsRpc);
  const updateForgeToken = useRpc(updateForgeTokenRpc);
  const updateForgeSshKey = useRpc(updateForgeSshKeyRpc);
  const query = useDevboxSecrets(host.id);
  const forgesQueryKey = ["devbox-forge-credentials", host.id] as const;
  const forgesQuery = useQuery({
    queryKey: forgesQueryKey,
    queryFn: () => listForges({}),
    staleTime: 15_000,
  });
  const secrets = query.data?.secrets ?? [];
  const forges = forgesQuery.data?.forges ?? [];

  const [addOpen, setAddOpen] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [envInput, setEnvInput] = useState("");
  const [hostsInput, setHostsInput] = useState("");
  const [portInput, setPortInput] = useState("443");
  const [descInput, setDescInput] = useState("");
  const [valueInput, setValueInput] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);
  const [rotateTarget, setRotateTarget] = useState<SecretMetadata | null>(null);
  const [rotateValue, setRotateValue] = useState("");
  const [rotateErr, setRotateErr] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SecretMetadata | null>(null);
  const [forgeTokenTarget, setForgeTokenTarget] = useState<ForgeCredential | null>(null);
  const [forgeTokenInput, setForgeTokenInput] = useState("");
  const [forgeTokenErr, setForgeTokenErr] = useState<string | null>(null);
  const [forgeKeyTarget, setForgeKeyTarget] = useState<ForgeCredential | null>(null);
  const [forgeKeyInput, setForgeKeyInput] = useState("");
  const [forgeKeyErr, setForgeKeyErr] = useState<string | null>(null);

  const openAddModal = () => {
    setNameInput("");
    setEnvInput("");
    setHostsInput("");
    setPortInput("443");
    setDescInput("");
    setValueInput("");
    setFormErr(null);
    setAddOpen(true);
  };

  const openRotateModal = (sec: SecretMetadata) => {
    setRotateTarget(sec);
    setRotateValue("");
    setRotateErr(null);
  };

  const addMut = useMutation({
    mutationFn: () => upsertSecret({
      name: nameInput.trim().toLowerCase(),
      env: envInput.trim().toUpperCase(),
      hosts: parseSecretHosts(hostsInput),
      port: Number(portInput.trim() || "443"),
      description: descInput.trim(),
      value: valueInput,
    }),
    onSuccess: ({ secret }) => {
      setAddOpen(false);
      setValueInput("");
      setFormErr(null);
      toast.show(`Added secret ${secret.name}`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: secretsQueryKey(host.id) });
      void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    },
    onError: (err) => setFormErr(errMsg(err)),
  });

  const rotateMut = useMutation({
    mutationFn: (sec: SecretMetadata) => upsertSecret({
      name: sec.name,
      env: sec.env,
      hosts: sec.hosts,
      port: sec.port,
      description: sec.description,
      value: rotateValue,
    }),
    onSuccess: ({ secret }) => {
      setRotateTarget(null);
      setRotateValue("");
      setRotateErr(null);
      toast.show(
        secret.usedByCount > 0
          ? `Rotated ${secret.name} (Sleep/Wake running VMs; sleeping VMs pick it up on Wake)`
          : `Rotated ${secret.name}`,
        { variant: "success" },
      );
      void queryClient.invalidateQueries({ queryKey: secretsQueryKey(host.id) });
      void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    },
    onError: (err) => setRotateErr(errMsg(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (name: string) => deleteSecret({ name }),
    onSuccess: ({ deleted, affectedInstances }) => {
      setDeleteTarget(null);
      toast.show(
        affectedInstances.length > 0
          ? `Deleted ${deleted} (rebuild ${affectedInstances.length} workspace(s) to drop it)`
          : `Deleted secret ${deleted}`,
        { variant: "info" },
      );
      void queryClient.invalidateQueries({ queryKey: secretsQueryKey(host.id) });
      void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const forgeTokenMut = useMutation({
    mutationFn: (forge: ForgeCredential) => updateForgeToken({ forge: forge.name, token: forgeTokenInput }),
    onSuccess: ({ name }, forge) => {
      setForgeTokenTarget(null);
      setForgeTokenInput("");
      setForgeTokenErr(null);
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

  const forgeKeyMut = useMutation({
    mutationFn: (forge: ForgeCredential) => updateForgeSshKey({ forge: forge.name, privateKey: forgeKeyInput }),
    onSuccess: ({ name }) => {
      setForgeKeyTarget(null);
      setForgeKeyInput("");
      setForgeKeyErr(null);
      toast.show(`Updated ${name} SSH key (takes effect on next Git fetch/push)`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: forgesQueryKey });
    },
    onError: (err) => setForgeKeyErr(errMsg(err)),
  });

  const submitAddForm = () => {
    if (addMut.isPending) return;
    const name = nameInput.trim().toLowerCase();
    const nameErr = validateSecretName(name);
    if (nameErr) { setFormErr(nameErr); return; }
    if (secrets.some((s) => s.name === name)) {
      setFormErr(`Secret '${name}' already exists. Rotate or delete it instead.`);
      return;
    }
    const envErr = validateSecretEnv(envInput);
    if (envErr) { setFormErr(envErr); return; }
    const hosts = parseSecretHosts(hostsInput);
    const hostErr = validateSecretHosts(hosts);
    if (hostErr) { setFormErr(hostErr); return; }
    const port = Number(portInput.trim() || "443");
    if (!Number.isInteger(port) || port < 1 || port > 65535) { setFormErr("Port must be between 1 and 65535."); return; }
    if (!valueInput) { setFormErr("Secret value is required."); return; }
    if (/[\0\r\n]/.test(valueInput)) { setFormErr("Secret value must be a single line."); return; }
    setFormErr(null);
    addMut.mutate();
  };

  const submitRotate = () => {
    if (rotateMut.isPending || !rotateTarget) return;
    if (!rotateValue) { setRotateErr("New secret value is required."); return; }
    if (/[\0\r\n]/.test(rotateValue)) { setRotateErr("Secret value must be a single line."); return; }
    setRotateErr(null);
    rotateMut.mutate(rotateTarget);
  };

  const submitForgeToken = () => {
    if (forgeTokenMut.isPending || !forgeTokenTarget) return;
    if (!forgeTokenInput) { setForgeTokenErr("Forge API token is required."); return; }
    if (/[\0\r\n]/.test(forgeTokenInput)) { setForgeTokenErr("Forge API token must be a single line."); return; }
    setForgeTokenErr(null);
    forgeTokenMut.mutate(forgeTokenTarget);
  };

  const submitForgeKey = () => {
    if (forgeKeyMut.isPending || !forgeKeyTarget) return;
    if (!forgeKeyInput.trim()) { setForgeKeyErr("SSH private key is required."); return; }
    setForgeKeyErr(null);
    forgeKeyMut.mutate(forgeKeyTarget);
  };

  const pad = layout.compact ? 14 : 24;
  const busy = addMut.isPending || rotateMut.isPending || deleteMut.isPending || forgeTokenMut.isPending || forgeKeyMut.isPending;

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 16 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", justifyContent: "space-between", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>
              Custom API secrets{secrets.length > 0 ? ` (${secrets.length})` : ""}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Host-proxied HTTPS tokens, opt-in per workspace under Network.
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
            <PillButton c={c} icon="Plus" label="Add secret" variant="surface" disabled={busy} onPress={openAddModal} />
          </View>
        </View>

        {query.isLoading ? (
          <View style={{ borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 24, alignItems: "center" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Loading secrets…</Text>
          </View>
        ) : query.isError ? (
          <View style={{ borderColor: c.statusDanger, borderWidth: 1, borderRadius: 12, padding: 24, alignItems: "center", gap: 10 }}>
            <Text style={{ color: c.statusDanger, fontSize: 13, textAlign: "center" }}>
              Could not load custom API secrets: {errMsg(query.error)}
            </Text>
            <PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void query.refetch()} />
          </View>
        ) : secrets.length === 0 ? (
          <View style={{ borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 32, alignItems: "center", gap: 10 }}>
            <Icon name="KeyRound" size={24} color={c.foregroundMuted} />
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>No custom API secrets configured</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, textAlign: "center" }}>
              Write-only under devbox, never exposed inside microVMs.
            </Text>
            <PillButton c={c} icon="Plus" label="Add secret" variant="surface" disabled={busy} onPress={openAddModal} />
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {secrets.map((sec) => (
              <View
                key={sec.name}
                style={{
                  backgroundColor: c.surface0,
                  borderColor: c.border,
                  borderWidth: 1,
                  borderRadius: 12,
                  paddingHorizontal: 16,
                  paddingVertical: 14,
                  flexDirection: layout.compact ? "column" : "row",
                  alignItems: layout.compact ? "stretch" : "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                  <View style={{ paddingTop: 2 }}>
                    <Icon name="KeyRound" size={16} color={c.foregroundMuted} />
                  </View>
                  <View style={{ flex: 1, gap: 3 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{sec.name}</Text>
                      <View style={{ backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                        <Text style={{ color: c.statusSuccess, fontSize: 11, fontWeight: "500" }}>{sec.env}</Text>
                      </View>
                    </View>
                    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13 }}>
                      {sec.hosts.map((h) => (sec.port !== 443 ? `${h}:${sec.port}` : h)).join(", ")}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {sec.description ? (
                        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                          {sec.description}
                        </Text>
                      ) : null}
                      <Text style={{ color: c.foregroundMuted, fontSize: 11, opacity: 0.75, flexShrink: 0 }}>
                        {sec.usedByCount > 0 ? `${sec.usedByCount} workspace${sec.usedByCount === 1 ? "" : "s"}` : "Unused"}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
                  <PillButton c={c} icon="RefreshCw" label="Rotate" variant="surface" size="xs" disabled={busy} onPress={() => openRotateModal(sec)} />
                  <PillButton c={c} icon="Trash2" variant="outline" accessibilityLabel={`Delete ${sec.name}`} disabled={busy} onPress={() => setDeleteTarget(sec)} />
                </View>
              </View>
            ))}
          </View>
        )}

        {forgesQuery.isError || forges.length > 0 ? (
          <View style={{ gap: 12, marginTop: 8 }}>
            <View style={{ height: 1, backgroundColor: c.border }} />
            <View style={{ gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>
                Forge credentials{forges.length > 0 ? ` (${forges.length})` : ""}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                Git SSH keys and $FORGE_TOKEN, auto-applied to matching forge workspaces.
              </Text>
            </View>
            {forgesQuery.isError ? (
              <View style={{ borderColor: c.statusDanger, borderWidth: 1, borderRadius: 12, padding: 18, alignItems: "center", gap: 8 }}>
                <Text style={{ color: c.statusDanger, fontSize: 13, textAlign: "center" }}>
                  Could not load forge credentials: {errMsg(forgesQuery.error)}
                </Text>
                <PillButton c={c} icon="RefreshCw" label="Retry" variant="surface" size="xs" onPress={() => void forgesQuery.refetch()} />
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                {forges.map((forge) => {
                  const hostsLabel = [
                    forge.port !== 22 ? `${forge.host}:${forge.port}` : forge.host,
                    ...forge.apiHosts,
                  ].join(", ");
                  return (
                    <View
                      key={forge.name}
                      style={{
                        backgroundColor: c.surface0,
                        borderColor: c.border,
                        borderWidth: 1,
                        borderRadius: 12,
                        paddingHorizontal: 16,
                        paddingVertical: 14,
                        flexDirection: layout.compact ? "column" : "row",
                        alignItems: layout.compact ? "stretch" : "center",
                        justifyContent: "space-between",
                        gap: 12,
                      }}
                    >
                      <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                        <View style={{ paddingTop: 2 }}>
                          <Icon name="GitBranch" size={16} color={c.foregroundMuted} />
                        </View>
                        <View style={{ flex: 1, gap: 4 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{forgeLabel(forge.name)}</Text>
                            <View style={{ backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                              <Text style={{ color: forge.hasSshKey ? c.statusSuccess : (c.statusWarning ?? c.accent), fontSize: 11, fontWeight: "500" }}>
                                {forge.hasSshKey ? "SSH" : "No SSH key"}
                              </Text>
                            </View>
                            <View style={{ backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                              <Text style={{ color: forge.hasToken ? c.statusSuccess : c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
                                {forge.hasToken ? "API token" : "No API token"}
                              </Text>
                            </View>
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
                            onPress={() => {
                              void copyText(forge.sshPublicKey);
                              toast.show(`Copied ${forge.name} SSH public key`, { variant: "success" });
                            }}
                          />
                        ) : null}
                        <PillButton
                          c={c}
                          icon="KeyRound"
                          label="SSH key"
                          variant="surface"
                          size="xs"
                          disabled={busy}
                          onPress={() => { setForgeKeyTarget(forge); setForgeKeyInput(""); setForgeKeyErr(null); }}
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
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        ) : null}
      </ScrollView>

      <Modal
        title="Add API secret"
        open={addOpen}
        onOpenChange={(next) => { if (!addMut.isPending) { setAddOpen(next); if (!next) { setFormErr(null); setValueInput(""); } } }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Name (slug)</Text>
              <TextInput
                value={nameInput}
                onChangeText={(t) => { setNameInput(t); if (formErr) setFormErr(null); }}
                placeholder="proxmox-ro"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 2, gap: 4 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Env variable</Text>
                <TextInput
                  value={envInput}
                  onChangeText={(t) => { setEnvInput(t.toUpperCase()); if (formErr) setFormErr(null); }}
                  placeholder="PROXMOX_API_TOKEN"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>HTTPS port</Text>
                <TextInput
                  value={portInput}
                  onChangeText={(t) => { setPortInput(t); if (formErr) setFormErr(null); }}
                  placeholder="443"
                  placeholderTextColor={c.foregroundMuted}
                  keyboardType="numeric"
                  editable={!addMut.isPending}
                  style={textInputStyle(c, 13)}
                />
              </View>
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Allowed hosts (domain or IPv4)</Text>
              <TextInput
                value={hostsInput}
                onChangeText={(t) => { setHostsInput(t); if (formErr) setFormErr(null); }}
                placeholder="pve.infra.local, api.stripe.com"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Secret value</Text>
              <TextInput
                value={valueInput}
                onChangeText={(t) => { setValueInput(t); if (formErr) setFormErr(null); }}
                placeholder="Paste API token or key"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>Description (optional, visible to Bots & Full Access)</Text>
              <TextInput
                value={descInput}
                onChangeText={(t) => { setDescInput(t); if (formErr) setFormErr(null); }}
                placeholder="Proxmox VE API (read-only)"
                placeholderTextColor={c.foregroundMuted}
                editable={!addMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>

            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              Write-only under devbox, injected in HTTPS headers outside microVMs.
            </Text>

            {formErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{formErr}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={addMut.isPending} onPress={() => { setAddOpen(false); setFormErr(null); setValueInput(""); }} />
              <PillButton c={c} label={addMut.isPending ? "Saving…" : "Add secret"} variant="primary" size="md" flex disabled={addMut.isPending} onPress={submitAddForm} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={rotateTarget ? `Rotate ${rotateTarget.name}` : "Rotate secret"}
        open={rotateTarget !== null}
        onOpenChange={(next) => { if (!rotateMut.isPending && !next) { setRotateTarget(null); setRotateValue(""); setRotateErr(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {rotateTarget ? (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <View style={{ backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                  <Text style={{ color: c.statusSuccess, fontSize: 11, fontWeight: "500" }}>{rotateTarget.env}</Text>
                </View>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                  {rotateTarget.hosts.map((h) => (rotateTarget.port !== 443 ? `${h}:${rotateTarget.port}` : h)).join(", ")}
                </Text>
              </View>
            ) : null}
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>New secret value</Text>
              <TextInput
                value={rotateValue}
                onChangeText={(t) => { setRotateValue(t); if (rotateErr) setRotateErr(null); }}
                placeholder="Paste new API token or key"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!rotateMut.isPending}
                style={textInputStyle(c, 13)}
              />
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              Sleep & Wake running workspaces to apply.
            </Text>
            {rotateErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{rotateErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={rotateMut.isPending} onPress={() => { setRotateTarget(null); setRotateValue(""); setRotateErr(null); }} />
              <PillButton c={c} label={rotateMut.isPending ? "Rotating…" : "Rotate value"} variant="primary" size="md" flex disabled={rotateMut.isPending} onPress={submitRotate} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal title="Delete secret" open={deleteTarget !== null} onOpenChange={(next) => { if (!deleteMut.isPending && !next) setDeleteTarget(null); }}>
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foreground, fontSize: 14 }}>
              Delete secret <Text style={{ fontWeight: "600" }}>{deleteTarget?.name}</Text> ({deleteTarget?.env})?
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              {deleteTarget && deleteTarget.usedByCount > 0
                ? `Used by ${deleteTarget.usedByCount} workspace${deleteTarget.usedByCount === 1 ? "" : "s"}.\nStopped workspaces must be rebuilt before waking.`
                : "Permanently removed from devbox."}
            </Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={deleteMut.isPending} onPress={() => setDeleteTarget(null)} />
              <PillButton c={c} label={deleteMut.isPending ? "Deleting…" : "Delete secret"} variant="danger" size="md" flex disabled={deleteMut.isPending || !deleteTarget} onPress={() => deleteTarget && deleteMut.mutate(deleteTarget.name)} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={forgeTokenTarget ? `Update ${forgeLabel(forgeTokenTarget.name)} API token` : "Update forge API token"}
        open={forgeTokenTarget !== null}
        onOpenChange={(next) => { if (!forgeTokenMut.isPending && !next) { setForgeTokenTarget(null); setForgeTokenInput(""); setForgeTokenErr(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {forgeTokenTarget ? (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <View style={{ backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
                  <Text style={{ color: c.statusSuccess, fontSize: 11, fontWeight: "500" }}>FORGE_TOKEN</Text>
                </View>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
                  {[forgeTokenTarget.host, ...forgeTokenTarget.apiHosts].join(", ")}
                </Text>
              </View>
            ) : null}
            <View style={{ gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>API token</Text>
              <TextInput
                value={forgeTokenInput}
                onChangeText={(t) => { setForgeTokenInput(t); if (forgeTokenErr) setForgeTokenErr(null); }}
                placeholder="Paste forge API token"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!forgeTokenMut.isPending}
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
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={forgeTokenMut.isPending} onPress={() => { setForgeTokenTarget(null); setForgeTokenInput(""); setForgeTokenErr(null); }} />
              <PillButton c={c} label={forgeTokenMut.isPending ? "Saving…" : "Update token"} variant="primary" size="md" flex disabled={forgeTokenMut.isPending} onPress={submitForgeToken} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title={forgeKeyTarget ? `Update ${forgeLabel(forgeKeyTarget.name)} SSH key` : "Update forge SSH key"}
        open={forgeKeyTarget !== null}
        onOpenChange={(next) => { if (!forgeKeyMut.isPending && !next) { setForgeKeyTarget(null); setForgeKeyInput(""); setForgeKeyErr(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 12 }}>
            {forgeKeyTarget ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {`${forgeKeyTarget.sshUser}@${forgeKeyTarget.host}${forgeKeyTarget.port !== 22 ? `:${forgeKeyTarget.port}` : ""}`}
              </Text>
            ) : null}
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
              {"Write-only under git-broker, active on next Git fetch/push.\nRegister the matching public key on the forge."}
            </Text>
            {forgeKeyErr ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>{forgeKeyErr}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={forgeKeyMut.isPending} onPress={() => { setForgeKeyTarget(null); setForgeKeyInput(""); setForgeKeyErr(null); }} />
              <PillButton c={c} label={forgeKeyMut.isPending ? "Saving…" : "Update SSH key"} variant="primary" size="md" flex disabled={forgeKeyMut.isPending} onPress={submitForgeKey} />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

const FORGE_LABELS: Record<string, string> = { all: "All", public: "Public", github: "GitHub", gitlab: "GitLab" };
function forgeLabel(name: string): string {
  return FORGE_LABELS[name] ?? (name ? name[0].toUpperCase() + name.slice(1) : name);
}

function ProjectsScreen({ theme, host, layout }: PluginScreenProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listProjects = useRpc(listProjectsRpc);
  const importProject = useRpc(importProjectRpc);
  const syncProjects = useRpc(syncProjectsRpc);
  const deleteProject = useRpc(deleteProjectRpc);

  const [filter, setFilter] = useState("all");
  const [importOpen, setImportOpen] = useState(false);
  const [source, setSource] = useState("public");
  const [target, setTarget] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const queryKey = ["devbox-projects", host.id];
  const query = useQuery({ queryKey, queryFn: () => listProjects({}), staleTime: 15_000 });

  const forges = query.data?.forges ?? [];
  const projects = query.data?.projects ?? [];
  const sources = useMemo(() => [...forges, "public"], [forges]);

  const sourceInitialized = useRef(false);
  useEffect(() => {
    if (!sourceInitialized.current && forges.length > 0) {
      sourceInitialized.current = true;
      setSource(forges[0]);
    }
  }, [forges]);

  const filterTabs = useMemo(
    () => ["all", ...Array.from(new Set([...forges, ...projects.map((p) => p.forge)]))],
    [forges, projects],
  );
  const visibleProjects = useMemo(
    () => (filter === "all" ? projects : projects.filter((p) => p.forge === filter)),
    [filter, projects],
  );

  const openImportModal = () => {
    setImportError(null);
    if (forges.length > 0 && !sources.includes(source)) setSource(forges[0]);
    setImportOpen(true);
  };

  const importMut = useMutation({
    mutationFn: () => (source === "public" ? importProject({ url: target.trim() }) : importProject({ forge: source, repo: target.trim() })),
    onSuccess: (res) => {
      setTarget("");
      setImportError(null);
      setImportOpen(false);
      toast.show(`Imported ${res.path.split("/").slice(-3).join("/")}`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => setImportError(errMsg(err)),
  });

  const syncMut = useMutation({
    mutationFn: (project?: string) => syncProjects(project ? { project } : {}),
    onSuccess: ({ results }) => {
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) toast.error(failed.map((r) => `${r.project}: ${r.error ?? "sync failed"}`).join(" · "));
      else if (results.length === 1) toast.show(`Synced ${results[0].project} (${results[0].sha ?? "ok"})`, { variant: "success" });
      else if (results.length > 1) toast.show(`Synced ${results.length} projects`, { variant: "success" });
      else toast.show("No projects to sync", { variant: "info" });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (project: string) => deleteProject({ project }),
    onSuccess: (res) => {
      setDeleteTarget(null);
      toast.show(`Deleted ${res.deleted}`, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const handleCopyBotPath = async (id: string) => {
    try { await copyText(`/projects/${id}`); toast.show(`Copied /projects/${id}`, { variant: "info" }); }
    catch { toast.error("Could not copy path to clipboard"); }
  };

  const pad = layout.compact ? 14 : 24;
  const busy = importMut.isPending || syncMut.isPending || deleteMut.isPending;

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 16 }}>
        <View style={{ flexDirection: layout.compact ? "column" : "row", justifyContent: "space-between", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-start", backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, padding: 3, gap: 2 }}>
            {filterTabs.map((tab) => {
              const active = filter === tab;
              return (
                <Pressable
                  key={tab}
                  accessibilityRole="button"
                  onPress={() => setFilter(tab)}
                  style={{ backgroundColor: active ? c.surface2 : "transparent", paddingHorizontal: 14, paddingVertical: 5, borderRadius: 999 }}
                >
                  <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500" }}>
                    {forgeLabel(tab)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
            <PillButton c={c} icon="RefreshCw" label={syncMut.isPending && syncMut.variables === undefined ? "Syncing…" : "Sync all"} variant="outline" disabled={busy || projects.length === 0} onPress={() => syncMut.mutate(undefined)} />
            <PillButton c={c} icon="Plus" label="Import project" variant="surface" disabled={busy} onPress={openImportModal} />
          </View>
        </View>

        {query.isLoading ? (
          <View style={{ borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 24, alignItems: "center" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Loading projects…</Text>
          </View>
        ) : visibleProjects.length === 0 ? (
          <View style={{ borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 32, alignItems: "center", gap: 10 }}>
            <Icon name="FolderGit2" size={24} color={c.foregroundMuted} />
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>
              {projects.length === 0 ? "No projects imported yet" : `No ${forgeLabel(filter)} projects`}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, textAlign: "center" }}>
              Imported repos are cloned via git-broker and mounted read-only at /projects for bots.
            </Text>
            {projects.length === 0 ? <PillButton c={c} icon="Plus" label="Import project" variant="surface" onPress={openImportModal} /> : null}
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {visibleProjects.map((p) => {
              const isDeclaredForge = p.forge !== "public";
              return (
                <View
                  key={p.id}
                  style={{
                    backgroundColor: c.surface0,
                    borderColor: c.border,
                    borderWidth: 1,
                    borderRadius: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 14,
                    flexDirection: layout.compact ? "column" : "row",
                    alignItems: layout.compact ? "stretch" : "center",
                    justifyContent: "space-between",
                    gap: 12,
                  }}
                >
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                    <View style={{ paddingTop: 2 }}>
                      <Icon name={isDeclaredForge ? "FolderGit2" : "Globe"} size={16} color={c.foregroundMuted} />
                    </View>
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{p.repo}</Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13 }}>/projects/{p.id}</Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
                        {host.label} · {p.branch || "HEAD"} · {p.sha || "?"}
                      </Text>
                    </View>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: layout.compact ? "flex-end" : "flex-start", gap: 8 }}>
                    <View style={{ backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 }}>
                      <Text style={{ color: isDeclaredForge ? c.statusSuccess : c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>{forgeLabel(p.forge)}</Text>
                    </View>
                    <PillButton c={c} icon="Copy" variant="outline" accessibilityLabel={`Copy /projects/${p.id}`} onPress={() => void handleCopyBotPath(p.id)} />
                    <PillButton c={c} icon="RefreshCw" label={syncMut.isPending && syncMut.variables === p.id ? "Syncing…" : "Sync"} variant="surface" size="xs" disabled={busy} onPress={() => syncMut.mutate(p.id)} />
                    <PillButton c={c} icon="Trash2" variant="outline" accessibilityLabel={`Delete ${p.id}`} disabled={busy} onPress={() => setDeleteTarget(p.id)} />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <Modal
        title="Import project"
        open={importOpen}
        onOpenChange={(next) => { if (!importMut.isPending) { setImportOpen(next); if (!next) setImportError(null); } }}
      >
        <Modal.Content>
          <View style={{ gap: 16 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>Source</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 3, gap: 4 }}>
                {sources.map((s) => {
                  const active = source === s;
                  return (
                    <Pressable
                      key={s}
                      accessibilityRole="button"
                      disabled={importMut.isPending}
                      onPress={() => { setSource(s); setImportError(null); }}
                      style={{ flex: 1, minWidth: 100, alignItems: "center", backgroundColor: active ? c.surface2 : "transparent", borderRadius: 7, paddingVertical: 7, paddingHorizontal: 10 }}
                    >
                      <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500" }}>
                        {s === "public" ? "Public HTTPS" : forgeLabel(s)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>
                {source === "public" ? "Repository URL" : "Repository"}
              </Text>
              <TextInput
                value={target}
                onChangeText={(text) => { setTarget(text); if (importError) setImportError(null); }}
                placeholder={source === "public" ? "https://github.com/owner/repo.git" : "Owner/repo"}
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!importMut.isPending}
                onSubmitEditing={() => { if (target.trim() && !importMut.isPending) importMut.mutate(); }}
                style={textInputStyle(c, 14)}
              />
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {source === "public"
                  ? "Cloned over HTTPS (no forge keys) into /projects/public/<owner>/<name> and registered in Paseo."
                  : `Cloned via git-broker into /projects/${source}/<owner>/<name> (read-only for bots) and registered in Paseo.`}
              </Text>
            </View>

            {importError ? (
              <View style={cardStyle(c, c.statusDanger)}>
                <Text style={{ color: c.statusDanger, fontSize: 13 }}>{importError}</Text>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={importMut.isPending} onPress={() => { setImportOpen(false); setImportError(null); }} />
              <PillButton c={c} label={importMut.isPending ? "Importing…" : "Import project"} variant="primary" size="md" flex disabled={importMut.isPending || !target.trim()} onPress={() => importMut.mutate()} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal title="Delete project" open={deleteTarget !== null} onOpenChange={(next) => { if (!deleteMut.isPending && !next) setDeleteTarget(null); }}>
        <Modal.Content>
          <View style={{ gap: 16 }}>
            <Text style={{ color: c.foreground, fontSize: 14 }}>
              Delete <Text style={{ fontWeight: "600" }}>{deleteTarget}</Text> from this Devbox?
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
              This removes the local /projects mirror on the VM and deletes the project and its workspaces from Paseo. The remote repository on your forge is untouched.
            </Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={deleteMut.isPending} onPress={() => setDeleteTarget(null)} />
              <PillButton c={c} label={deleteMut.isPending ? "Deleting…" : "Delete project"} variant="danger" size="md" flex disabled={deleteMut.isPending || !deleteTarget} onPress={() => deleteTarget && deleteMut.mutate(deleteTarget)} />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}

const shortDate = (iso?: string): string => (iso && iso.length >= 10 ? iso.slice(0, 10) : "");
const shortDigest = (digest?: string): string => (digest ? digest.replace(/^sha256:/, "").slice(0, 8) : "");

function sameRules(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a), sb = new Set(b);
  return sa.size === sb.size && [...sa].every((v) => sb.has(v));
}

const sandboxQueryKey = (hostId: string, workspaceId: string) => ["devbox-sandbox-status", hostId, workspaceId] as const;

function SandboxHeaderIcon({ theme, host, workspaceId, size, color }: PluginButtonIconProps) {
  const getStatus = useRpc(getSandboxStatusRpc);
  const query = useQuery({
    queryKey: sandboxQueryKey(host.id, workspaceId),
    queryFn: () => getStatus({ workspaceId }),
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data?.sandbox?.rebuild?.status === "running" ? 3_000 : 120_000),
  });
  const s = query.data?.sandbox;
  const failed = s?.rebuild?.status === "failed";
  const activeOrOutdated = s?.rebuild?.status === "running" || Boolean(s?.recipeOutdated || s?.configOutdated);
  const sleeping = s?.state === "stopped";
  return (
    <Icon
      name={failed ? "AlertTriangle" : activeOrOutdated ? "RefreshCw" : sleeping ? "Moon" : "Box"}
      size={size}
      color={failed ? theme.colors.statusDanger : activeOrOutdated ? (theme.colors.statusWarning ?? theme.colors.accent) : color}
    />
  );
}

function SandboxPopover({ workspaceId, host, theme, layout, close }: PluginButtonContentProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const getStatus = useRpc(getSandboxStatusRpc);
  const rebuildSandbox = useRpc(rebuildSandboxRpc);
  const setSandboxPower = useRpc(setSandboxPowerRpc);
  const setSandboxKeepAlive = useRpc(setSandboxKeepAliveRpc);
  const isRunning = useWorkspace(workspaceId, (w) => w.indicator === "running");

  const queryKey = sandboxQueryKey(host.id, workspaceId);
  const query = useQuery({
    queryKey,
    queryFn: () => getStatus({ workspaceId, fresh: true }),
    refetchOnMount: "always",
    refetchInterval: (q) => (q.state.data?.sandbox?.rebuild?.status === "running" ? 2_000 : false),
  });
  const sandbox = query.data?.sandbox ?? null;
  const secretsQuery = useDevboxSecrets(host.id);
  const availableSecrets = secretsQuery.data?.secrets ?? [];

  const [selectedMemGb, setSelectedMemGb] = useState<number | null>(null);
  const [internetDraft, setInternetDraft] = useState<InternetPolicy>("allow");
  const [lanDraft, setLanDraft] = useState("");
  const [forgeDraft, setForgeDraft] = useState(true);
  const [secretsDraft, setSecretsDraft] = useState<string[]>([]);
  const [lanErr, setLanErr] = useState<string | null>(null);
  const [editingMem, setEditingMem] = useState(false);
  const [editingNet, setEditingNet] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const dirtyRef = useRef(false);
  const watchedRebuildRef = useRef<{ startedAt: string; changed: boolean; local: boolean } | null>(null);

  useEffect(() => {
    if (!sandbox || dirtyRef.current) return;
    setSelectedMemGb(sandbox.memoryMb ? Math.round(sandbox.memoryMb / 1024) : WORKER_MEMORY_DEFAULT_GB);
    setInternetDraft(sandbox.internet);
    setLanDraft(sandbox.lanAllow.join(", "));
    setForgeDraft(sandbox.forgeAccess);
    setSecretsDraft(sandbox.secrets);
    setLanErr(null);
  }, [sandbox?.instance, sandbox?.memoryMb, sandbox?.internet, sandbox?.forgeAccess, sandbox?.lanAllow.join(","), sandbox?.secrets.join(",")]);

  const rebuildState = sandbox?.rebuild;
  const isServerRebuilding = rebuildState?.status === "running";

  useEffect(() => {
    if (!rebuildState) return;
    if (rebuildState.status === "running") {
      if (!watchedRebuildRef.current || watchedRebuildRef.current.startedAt !== rebuildState.startedAt) {
        watchedRebuildRef.current = { startedAt: rebuildState.startedAt, changed: false, local: false };
      }
      return;
    }
    const watched = watchedRebuildRef.current;
    if (!watched || watched.startedAt !== rebuildState.startedAt) return;
    watchedRebuildRef.current = null;
    if (rebuildState.status === "succeeded") {
      void queryClient.invalidateQueries({ queryKey: portsQueryKey(host.id, workspaceId) });
      if (watched.local) {
        dirtyRef.current = false;
        toast.show(watched.changed ? "Settings applied and microVM rebuilt" : "MicroVM rebuilt", { variant: "success" });
        close();
      }
    }
  }, [rebuildState?.status, rebuildState?.startedAt, rebuildState?.finishedAt, host.id, workspaceId, queryClient, toast, close]);

  useEffect(() => {
    if (!isServerRebuilding || !rebuildState?.startedAt) {
      setElapsedSec(0);
      return;
    }
    const startMs = Date.parse(rebuildState.startedAt) || Date.now();
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [isServerRebuilding, rebuildState?.startedAt]);

  const rebuildMut = useMutation({
    mutationFn: (payload: { memoryGb?: number; lanAllow?: string[]; secrets?: string[]; internet?: InternetPolicy; forgeAccess?: boolean }) =>
      rebuildSandbox({ workspaceId, ...payload }),
    onSuccess: (res, vars) => {
      const changed =
        vars.memoryGb !== undefined
        || vars.lanAllow !== undefined
        || vars.secrets !== undefined
        || vars.internet !== undefined
        || vars.forgeAccess !== undefined;
      if (res.sandbox.rebuild?.status === "running") {
        watchedRebuildRef.current = { startedAt: res.sandbox.rebuild.startedAt, changed, local: true };
      }
      queryClient.setQueryData(queryKey, { sandbox: res.sandbox });
    },
  });

  const powerMut = useMutation({
    mutationFn: (action: "sleep" | "wake") => setSandboxPower({ workspaceId, action }),
    onSuccess: (res, action) => {
      queryClient.setQueryData(queryKey, { sandbox: res.sandbox });
      if (action === "sleep") {
        void queryClient.invalidateQueries({ queryKey: portsQueryKey(host.id, workspaceId) });
      }
      toast.show(action === "sleep" ? "MicroVM is sleeping" : "MicroVM is awake", { variant: "success" });
    },
  });

  const keepAliveMut = useMutation({
    mutationFn: (keepAlive: boolean) => setSandboxKeepAlive({ workspaceId, keepAlive }),
    onMutate: (keepAlive) => {
      const prev = queryClient.getQueryData<{ sandbox: SandboxStatus | null }>(queryKey);
      if (prev?.sandbox) {
        queryClient.setQueryData(queryKey, { sandbox: { ...prev.sandbox, keepAlive } });
      }
      return { prev };
    },
    onSuccess: (res, keepAlive) => {
      queryClient.setQueryData(queryKey, { sandbox: res.sandbox });
      if (keepAlive && res.wakeError) {
        toast.show(`Keep alive enabled, could not wake: ${res.wakeError}`, { variant: "info" });
      }
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev !== undefined) queryClient.setQueryData(queryKey, ctx.prev);
    },
  });

  const isRebuilding = rebuildMut.isPending || isServerRebuilding;
  const isPowerBusy = isRebuilding || powerMut.isPending;
  const isBusy = isPowerBusy || keepAliveMut.isPending;

  const popoverWidthStyle = layout.compact ? undefined : { width: 332 };

  if (!sandbox) {
    return (
      <View style={{ padding: 14, ...popoverWidthStyle }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
          {query.isLoading ? "Loading microVM status…" : "No microVM sandbox found for this workspace."}
        </Text>
      </View>
    );
  }

  const yellow = c.statusWarning ?? c.accent;
  const needsUpdate = sandbox.recipeOutdated || sandbox.configOutdated;
  const currentMemGb = sandbox.memoryMb ? Math.round(sandbox.memoryMb / 1024) : WORKER_MEMORY_DEFAULT_GB;
  const effectiveMemGb = selectedMemGb ?? currentMemGb;
  const memChanged = sandbox.mode !== "bot" && effectiveMemGb !== currentMemGb;
  const showLan = LAN_ENABLED || sandbox.lanAllow.length > 0;
  const parsedLan = lanDraft.trim() ? parseLanRules(lanDraft) : [];
  const internetChanged = internetDraft !== sandbox.internet;
  const lanChanged = showLan && !sameRules(parsedLan, sandbox.lanAllow);
  const forgeChanged = sandbox.hasForge && forgeDraft !== sandbox.forgeAccess;
  const secretsChanged = !sameRules(secretsDraft, sandbox.secrets);
  const netChanged = internetChanged || lanChanged || forgeChanged || secretsChanged;
  const lanBlockedByPolicy = !LAN_ENABLED && parsedLan.length > 0;
  const hasChanges = memChanged || netChanged;
  const netSummary = formatNetworkSummary(internetDraft, showLan ? parsedLan : [], forgeDraft, sandbox.hasForge, false, secretsDraft.length);
  const modeLabel = sandbox.mode === "full" ? "FULL" : sandbox.mode === "bot" ? "BOT" : "WORKER";
  const currentImageInfo = [shortDate(sandbox.imageBuilt), shortDigest(sandbox.imageDigest)].filter(Boolean).join(" · ");
  const latestImageInfo = [shortDate(sandbox.latestImageBuilt), shortDigest(sandbox.latestImageDigest)].filter(Boolean).join(" · ");

  const updateReasons = [
    ...(sandbox.recipeOutdated ? ["Image recipe updated"] : []),
    ...(sandbox.configOutdated ? ["Sandbox config or rules updated"] : []),
  ];

  const setLanValue = (value: string) => {
    dirtyRef.current = true;
    setLanDraft(value);
    setLanErr(null);
  };

  const closeNetEditor = () => {
    if (LAN_ENABLED && parsedLan.length > 0) {
      const problem = validateLanRules(parsedLan);
      if (problem) { setLanErr(problem); return; }
    }
    setLanErr(null);
    setEditingNet(false);
  };

  const resetActionErrors = () => {
    rebuildMut.reset();
    powerMut.reset();
    keepAliveMut.reset();
  };

  const handleRebuild = () => {
    if (isBusy || lanBlockedByPolicy) return;
    if (LAN_ENABLED && parsedLan.length > 0) {
      const problem = validateLanRules(parsedLan);
      if (problem) { setLanErr(problem); setEditingNet(true); return; }
    }
    setLanErr(null);
    resetActionErrors();
    const availableNames = new Set(availableSecrets.map((s) => s.name));
    const finalSecrets = secretsQuery.isSuccess ? secretsDraft.filter((n) => availableNames.has(n)) : secretsDraft;
    rebuildMut.mutate({
      ...(memChanged ? { memoryGb: effectiveMemGb } : {}),
      ...(internetChanged ? { internet: internetDraft } : {}),
      ...(lanChanged ? { lanAllow: parsedLan } : {}),
      ...(forgeChanged ? { forgeAccess: forgeDraft } : {}),
      ...(secretsChanged ? { secrets: finalSecrets } : {}),
    });
  };

  const isSandboxRunning = sandbox.state === "running";
  const displayState = sandbox.state === "stopped" ? "sleeping" : sandbox.state;

  const actionLabel = isRebuilding
    ? (elapsedSec > 0 ? `Rebuilding… (${elapsedSec}s)` : "Rebuilding…")
    : hasChanges
      ? "Apply & rebuild"
      : needsUpdate
        ? "Update microVM"
        : "Rebuild microVM";

  const actionError = rebuildMut.isError
    ? errMsg(rebuildMut.error)
    : (rebuildState?.status === "failed"
      ? (rebuildState.error ?? "Rebuild failed.")
      : powerMut.isError
        ? errMsg(powerMut.error)
        : keepAliveMut.isError
          ? errMsg(keepAliveMut.error)
          : null);

  return (
    <View style={{ flex: 1, minHeight: 0, ...popoverWidthStyle }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12, gap: 10 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Box" size={15} color={c.foreground} />
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Sandbox</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ backgroundColor: c.surface2, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>{modeLabel}</Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{displayState}</Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <PillButton
            c={c}
            icon={isSandboxRunning ? "Moon" : "Play"}
            iconTint={isSandboxRunning ? c.foregroundMuted : c.statusSuccess}
            label={powerMut.isPending ? (isSandboxRunning ? "Sleeping…" : "Waking…") : (isSandboxRunning ? "Sleep" : "Wake")}
            variant="surface"
            size="xs"
            disabled={isPowerBusy}
            onPress={() => {
              if (isBusy) return;
              resetActionErrors();
              powerMut.mutate(isSandboxRunning ? "sleep" : "wake");
            }}
          />
          {sandbox.mode !== "bot" ? (
            <CompactSwitch
              c={c}
              label="Keep alive"
              icon="Coffee"
              iconTint={sandbox.keepAlive ? yellow : c.foregroundMuted}
              value={sandbox.keepAlive}
              disabled={isPowerBusy}
              onValueChange={(next) => {
                if (isBusy) return;
                resetActionErrors();
                keepAliveMut.mutate(next);
              }}
            />
          ) : null}
        </View>

        <View style={{ height: 1, backgroundColor: c.foregroundMuted, opacity: 0.28 }} />

        <View style={{ ...cardStyle(c, (isRebuilding || needsUpdate) ? yellow : undefined), padding: 10, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name={(isRebuilding || needsUpdate) ? "RefreshCw" : "CheckCircle2"} size={14} color={(isRebuilding || needsUpdate) ? yellow : c.statusSuccess} />
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
              {isRebuilding ? "Rebuilding microVM…" : needsUpdate ? "Update available" : "Up to date"}
            </Text>
          </View>
          {isRebuilding ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Backing up sessions and recreating the microVM. You can close this popover.
            </Text>
          ) : updateReasons.length > 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{updateReasons.join(" · ")}</Text>
          ) : null}
          {currentImageInfo ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>Image {currentImageInfo}</Text>
          ) : null}
          {!sandbox.recipeOutdated && sandbox.nightlyOutdated ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              Newer nightly image available{latestImageInfo ? ` (${latestImageInfo})` : ""}
            </Text>
          ) : null}
        </View>

        {sandbox.mode !== "bot" && WORKER_MEMORY_PRESETS_GB.length > 1 ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Memory</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ color: memChanged ? yellow : c.foreground, fontSize: 12, fontWeight: "600" }}>
                  {effectiveMemGb}G
                </Text>
                <PillButton
                  c={c}
                  icon={editingMem ? "ChevronUp" : "Pencil"}
                  variant="outline"
                  size="xs"
                  accessibilityLabel={editingMem ? "Collapse memory options" : "Edit memory limit"}
                  disabled={isRebuilding}
                  onPress={() => setEditingMem((v) => !v)}
                />
              </View>
            </View>
            {editingMem ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {WORKER_MEMORY_PRESETS_GB.map((gb) => {
                  const selected = gb === effectiveMemGb;
                  return (
                    <PillButton
                      key={gb}
                      c={c}
                      label={`${gb}G`}
                      variant={selected ? "primary" : "surface"}
                      size="xs"
                      disabled={isRebuilding}
                      onPress={() => { dirtyRef.current = true; setSelectedMemGb(gb); setEditingMem(false); }}
                    />
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", flexShrink: 0 }}>Network</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
              <Text style={{ color: netChanged ? yellow : c.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
                {netSummary}
              </Text>
              <PillButton
                c={c}
                icon={editingNet ? "ChevronUp" : "Pencil"}
                variant="outline"
                size="xs"
                accessibilityLabel={editingNet ? "Collapse network editor" : "Edit network policy"}
                disabled={isRebuilding}
                onPress={() => (editingNet ? closeNetEditor() : setEditingNet(true))}
              />
            </View>
          </View>
          {lanBlockedByPolicy ? (
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ color: yellow, fontSize: 11, flex: 1 }}>
                LAN access is disabled by host policy. Set LAN to Deny to rebuild.
              </Text>
              <PillButton
                c={c}
                label="Deny LAN"
                variant="outline"
                size="xs"
                accessibilityLabel="Clear LAN access rules"
                disabled={isRebuilding}
                onPress={() => setLanValue("")}
              />
            </View>
          ) : null}
          {editingNet ? (
            <NetworkPolicyFields
              c={c}
              internet={internetDraft}
              lanDraft={lanDraft}
              lanErr={lanErr}
              forgeAccess={forgeDraft}
              hasForge={sandbox.hasForge}
              availableSecrets={availableSecrets}
              selectedSecrets={secretsDraft}
              secretsLoaded={secretsQuery.isSuccess}
              secretsError={secretsQuery.isError}
              disabled={isRebuilding}
              mobile={layout.compact || layout.platform !== "web"}
              onInternetChange={(next) => { dirtyRef.current = true; setInternetDraft(next); }}
              onLanChange={setLanValue}
              onLanSubmit={closeNetEditor}
              onForgeChange={(next) => { dirtyRef.current = true; setForgeDraft(next); }}
              onSecretsChange={(next) => { dirtyRef.current = true; setSecretsDraft(next); }}
            />
          ) : null}
        </View>

        {isRunning && isSandboxRunning && !isRebuilding ? (
          <View style={{ ...cardStyle(c, yellow), padding: 9, flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="AlertTriangle" size={14} color={yellow} />
            <Text style={{ color: c.foreground, fontSize: 12, flex: 1 }}>
              An agent is currently running and will be interrupted.
            </Text>
          </View>
        ) : null}

        <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
          {"Rebuild preserves workspace data and sessions.\nResets system packages, Docker, and forwarded ports."}
        </Text>
      </ScrollView>

      <View style={{ flexShrink: 0, borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
        {actionError ? (
          <View style={{ ...cardStyle(c, c.statusDanger), padding: 8 }}>
            <Text style={{ color: c.statusDanger, fontSize: 12 }}>{actionError}</Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row" }}>
          <PillButton
            c={c}
            icon="RefreshCw"
            label={actionLabel}
            variant="primary"
            size="sm"
            flex
            disabled={isPowerBusy || lanBlockedByPolicy}
            onPress={handleRebuild}
          />
        </View>
      </View>
    </View>
  );
}

export default function contribute(client: PluginClientContext) {
  const disposers = [
    client.addNewWorkspaceItem({ id: "sandbox-controls", Component: SandboxControlsField }),
    client.addChatFooterItem({ id: "workspace-approval", Component: WorkspaceApprovalFooter }),
    client.addComposerItem({ id: "ask-questions", Component: AskQuestionsToggle }),
    client.addWorkspaceRowBadgeItem({ id: "sandbox-profile-badge", title: "Sandbox profile", icon: "Shield", Component: SandboxProfileBadge }),
    client.addScreen({ id: "projects", title: "Projects", Component: ProjectsScreen }),
    client.addSidebarFooterItem({ id: "projects", title: "Projects", Component: ProjectsSidebarItem }),
    client.addScreen({ id: "secrets", title: "Secrets", Component: SecretsScreen }),
    client.addSidebarFooterItem({ id: "secrets", title: "Secrets", Component: SecretsSidebarItem }),
  ];

  const headerButtons = new Map<string, { ports?: { remove(): void }; sandbox?: { remove(): void } }>();
  let disposed = false;
  let unsubscribeWorkspaces: (() => void) | null = null;
  let releaseSubscription: (() => Promise<void>) | null = null;

  type WsLike = { id: string; workspaceDirectory?: string; directory?: string; archivingAt?: string | null };
  const removeWorkspaceButtons = (id: string) => {
    const entry = headerButtons.get(id);
    if (!entry) return;
    entry.ports?.remove();
    entry.sandbox?.remove();
    headerButtons.delete(id);
  };

  const syncWorkspaceButtons = (ws: WsLike) => {
    if (disposed) return;
    const dir = ws.workspaceDirectory ?? ws.directory ?? "";
    const isBot = isBotPath(dir);
    const isWorker = dir.startsWith(WORK_PREFIX) && !isBot && !ws.archivingAt;
    const isSandbox = (dir.startsWith(WORK_PREFIX) || isBot) && !ws.archivingAt;

    const current = headerButtons.get(ws.id) ?? {};
    if (isWorker) {
      if (!current.ports) {
        current.ports = client.addHeaderButton({
          id: "ports",
          workspaceId: ws.id,
          button: {
            title: "Port forwarding",
            icon: PortsHeaderIcon,
            label: "Ports",
            behavior: { kind: "popover", Content: PortsPopover },
          },
        });
      }
    } else if (current.ports) {
      current.ports.remove();
      current.ports = undefined;
    }

    if (isSandbox) {
      if (!current.sandbox) {
        current.sandbox = client.addHeaderButton({
          id: "sandbox",
          workspaceId: ws.id,
          button: {
            title: "Sandbox microVM",
            icon: SandboxHeaderIcon,
            label: "Sandbox",
            behavior: { kind: "popover", Content: SandboxPopover },
          },
        });
      }
    } else if (current.sandbox) {
      current.sandbox.remove();
      current.sandbox = undefined;
    }

    if (current.ports || current.sandbox) headerButtons.set(ws.id, current);
    else headerButtons.delete(ws.id);
  };

  const applySnapshot = (entries: WsLike[]) => {
    const seen = new Set<string>();
    for (const entry of entries) { seen.add(entry.id); syncWorkspaceButtons(entry); }
    for (const id of [...headerButtons.keys()]) {
      if (!seen.has(id)) removeWorkspaceButtons(id);
    }
  };

  void client.paseo.workspaces
    .list({ subscribe: {} })
    .then((res) => {
      if (disposed) { void res.subscription?.release().catch(() => {}); return; }
      applySnapshot(res.entries ?? []);
      if (res.subscription) {
        releaseSubscription = () => res.subscription!.release();
        unsubscribeWorkspaces = res.subscription.subscribe({
          snapshot: (snap) => applySnapshot(snap.entries ?? []),
          update: (message) => {
            if (message.type !== "workspace_update") return;
            if (message.payload.kind === "upsert") syncWorkspaceButtons(message.payload.workspace);
            else if (message.payload.kind === "remove") removeWorkspaceButtons(message.payload.id);
          },
        });
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    unsubscribeWorkspaces?.();
    void releaseSubscription?.().catch(() => {});
    for (const id of [...headerButtons.keys()]) removeWorkspaceButtons(id);
    headerButtons.clear();
    for (const dispose of disposers) dispose();
  };
}
