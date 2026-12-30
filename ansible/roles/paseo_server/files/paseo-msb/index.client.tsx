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
import { listLanRequestsRpc, parseLanRules, resolveLanRequestRpc, validateLanRules, type LanApprovalRequest } from "./shared/lan";
import { listPortsRpc, startPortForwardRpc, stopPortForwardRpc } from "./shared/ports";
import { deleteProjectRpc, importProjectRpc, listProjectsRpc, syncProjectsRpc } from "./shared/projects";
import { getSandboxStatusRpc, rebuildSandboxRpc } from "./shared/sandbox";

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

const PROFILE_OPTIONS: readonly { value: SandboxProfile; label: string; description: string; icon: string; warning?: boolean }[] = [
  { value: "worker", label: "Worker", description: "Git + Docker microVM, no Paseo control", icon: "Shield" },
  { value: "full", label: "Full Access", description: "Worker microVM + Paseo orchestration (manual only)", icon: "ShieldAlert", warning: true },
  { value: "bot", label: "Bot", description: "MicroVM with Paseo MCP control & /projects:ro, no git keys", icon: "Bot" },
];

function resolveSelectedProfile(projectName: string | null | undefined, hasProject: boolean, explicit: unknown): SandboxProfile {
  const defaultProfile: SandboxProfile = projectName === "bot" || projectName === "Bots" ? "bot" : "worker";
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

function SandboxProfileField({ theme, layout }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";
  const options = nw.project ? PROFILE_OPTIONS : PROFILE_OPTIONS.filter((o) => o.value !== "bot");
  const explicit = nw.metadata["paseo-msb.profile"];
  const value = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), explicit);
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

function LanScopeField({ theme, layout }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";

  if (!LAN_ENABLED) return null;

  const rawRules = nw.metadata["paseo-msb.lanAllow"];
  const currentRules =
    Array.isArray(rawRules) && rawRules.every((r) => typeof r === "string") && rawRules.length > 0
      ? (rawRules as string[])
      : [];
  const enabled = currentRules.length > 0;
  const yellow = c.statusWarning ?? c.accent;
  const showEditor = () => {
    setDraft(currentRules.join(", "));
    setErr(null);
    editor.show();
  };
  const apply = async (value: string = draft) => {
    if (saving) return;
    const trimmed = value.trim();
    const parsed = trimmed ? parseLanRules(trimmed) : [];
    if (parsed.length > 0) {
      const problem = validateLanRules(parsed);
      if (problem) { setErr(problem); return; }
    }
    setSaving(true);
    setErr(null);
    try {
      await nw.setMetadata({ "paseo-msb.lanAllow": parsed.length > 0 ? parsed : null });
      editor.close();
    } catch (error) {
      setErr(errMsg(error));
    } finally {
      setSaving(false);
    }
  };

  const label = !enabled ? "LAN: Off" : currentRules.length === 1 && currentRules[0] === "private" ? "LAN: Private" : currentRules.join(", ");

  return (
    <View ref={editor.triggerRef} collapsable={false} style={isMobile ? { flex: 1, minWidth: 0 } : undefined}>
      {isMobile ? (
        <MobileFieldTile
          c={c}
          icon="Network"
          iconTint={enabled ? yellow : c.foregroundMuted}
          label={label}
          accentBorder={enabled ? yellow : undefined}
          accessibilityLabel={enabled ? `LAN access: ${currentRules.join(", ")}` : "LAN access: Off"}
          onPress={showEditor}
        />
      ) : (
        <PillButton
          c={c}
          icon="Network"
          iconTint={enabled ? yellow : c.foregroundMuted}
          size="xs"
          accessibilityLabel={enabled ? `LAN access: ${currentRules.join(", ")}` : "LAN access: Off (empty = no LAN)"}
          onPress={showEditor}
        />
      )}
      {editor.open ? (
        <AnchoredEditor c={c} title="LAN access (optional)" anchor={editor.anchor} sheet={isMobile} onClose={editor.dismiss}>
          <InlineEditorInput
            c={c}
            value={draft}
            onChangeText={(value) => { setDraft(value); if (err) setErr(null); }}
            onSubmit={() => void apply()}
            placeholder="Empty = no LAN | private | IP/CIDR[:proto[:port]]"
            color={err ? c.statusDanger : draft.trim() ? yellow : c.foreground}
            disabled={saving}
            mobile={isMobile}
          />
          {err ? <Text style={{ color: c.statusDanger, fontSize: isMobile ? 12 : 11 }}>{err}</Text> : null}
          <EditorActions
            c={c}
            saving={saving}
            mobile={isMobile}
            left={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <PillButton
                  c={c}
                  label="Off"
                  variant="secondary"
                  size={isMobile ? "sm" : "xs"}
                  disabled={saving}
                  onPress={() => { setDraft(""); void apply(""); }}
                />
                <PillButton
                  c={c}
                  label="Private"
                  variant="secondary"
                  size={isMobile ? "sm" : "xs"}
                  disabled={saving}
                  onPress={() => { setDraft("private"); void apply("private"); }}
                />
              </View>
            }
            onCancel={editor.dismiss}
            onApply={() => void apply()}
          />
        </AnchoredEditor>
      ) : null}
    </View>
  );
}

function MemoryLimitField({ theme, layout }: PluginNewWorkspaceItemProps) {
  const c = theme.colors;
  const nw = useNewWorkspace();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const editor = useAnchoredEditor(saving);
  const isMobile = layout.compact || layout.platform !== "web";
  const profile = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), nw.metadata["paseo-msb.profile"]);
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
  const profile = resolveSelectedProfile(nw.project?.name, Boolean(nw.project), explicit);
  const rawMem = nw.metadata["paseo-msb.memoryGb"];
  const staleProfile = explicit !== undefined && explicit !== null && explicit !== profile;
  const staleLan = !LAN_ENABLED && nw.metadata["paseo-msb.lanAllow"] !== undefined && nw.metadata["paseo-msb.lanAllow"] !== null;
  const staleMem = rawMem !== undefined && rawMem !== null && (profile === "bot" || WORKER_MEMORY_PRESETS_GB.length <= 1 || typeof rawMem !== "number" || !WORKER_MEMORY_PRESETS_GB.includes(rawMem));

  useEffect(() => {
    if (!staleProfile && !staleLan && !staleMem) return;
    void nw.setMetadata({
      ...(staleProfile ? { "paseo-msb.profile": null } : {}),
      ...(staleLan ? { "paseo-msb.lanAllow": null } : {}),
      ...(staleMem ? { "paseo-msb.memoryGb": null } : {}),
    }).catch(() => {});
  }, [nw.setMetadata, staleProfile, staleLan, staleMem]);

  return (
    <View style={{ flexDirection: "row", alignItems: isMobile ? "stretch" : "center", gap: isMobile ? 8 : 6 }}>
      <BranchNameField {...props} />
      <SandboxProfileField {...props} />
      <MemoryLimitField {...props} />
      {LAN_ENABLED ? <LanScopeField {...props} /> : null}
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

const BADGE_SPECS: Record<string, { icon: string; label: string; tone: "info" | "warning" | "muted" | "danger"; a11y: string }> = {
  "bot:lan": { icon: "Bot", label: "BOT · LAN", tone: "warning", a11y: "Bot microVM with LAN access" },
  bot: { icon: "Bot", label: "BOT", tone: "info", a11y: "Bot microVM" },
  "full:lan": { icon: "ShieldAlert", label: "FULL · LAN", tone: "warning", a11y: "Full Access microVM with LAN access" },
  full: { icon: "ShieldAlert", label: "FULL", tone: "warning", a11y: "Full Access microVM" },
  "worker:lan": { icon: "Network", label: "WORKER · LAN", tone: "warning", a11y: "Worker microVM with LAN access" },
  worker: { icon: "Shield", label: "WORKER", tone: "muted", a11y: "Worker microVM" },
  host: { icon: "AlertTriangle", label: "HOST", tone: "danger", a11y: "Unisolated host workspace (blocked)" },
};

function SandboxProfileBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const key = useWorkspace(workspaceId, (workspace) => {
    const directory = workspace.directory;
    if (!directory) return null;
    const msb = workspace.metadata?.["paseo-msb"];
    const obj = msb && typeof msb === "object" && !Array.isArray(msb) ? (msb as { mode?: unknown; lanAllow?: unknown }) : null;
    const mode = typeof obj?.mode === "string" ? obj.mode : null;
    const hasLan = Array.isArray(obj?.lanAllow) && obj.lanAllow.length > 0;
    if (mode === "bot" || isBotPath(directory)) return hasLan ? "bot:lan" : "bot";
    if (mode === "full") return hasLan ? "full:lan" : "full";
    if (mode === "worker") return hasLan ? "worker:lan" : "worker";
    if (directory.startsWith(WORK_PREFIX)) {
      const slug = workSlug(directory);
      return slug.startsWith("wfull") ? "full" : slug.startsWith("wlan") ? "worker:lan" : "worker";
    }
    return "host";
  });
  const spec = key ? BADGE_SPECS[key] : null;
  return spec ? <WorkspaceRowBadge icon={spec.icon} label={spec.label} tone={spec.tone} accessibilityLabel={spec.a11y} /> : null;
}

function LanApprovalFooter({ agentId, host, theme }: PluginChatFooterItemProps) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listRequests = useRpc(listLanRequestsRpc);
  const resolveRequest = useRpc(resolveLanRequestRpc);
  const canRequestLan = Boolean(useAgent(agentId, (a) => isBotPath(a?.cwd) || isFullPath(a?.cwd)));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const query = useQuery({
    queryKey: ["devbox-lan-requests", host.id, agentId],
    queryFn: () => listRequests({ agentId }),
    enabled: LAN_ENABLED && canRequestLan,
    refetchInterval: 2_000,
  });

  const decideMut = useMutation({
    mutationFn: (payload: { id: string; approved: boolean; lanAllow?: string[] }) => resolveRequest(payload),
    onSuccess: (res, vars) => {
      setErrors(({ [vars.id]: _drop, ...rest }) => rest);
      toast.show(
        vars.approved ? `LAN rules approved (${(res.lanAllow ?? []).join(", ")})` : "Denied LAN workspace request",
        { variant: vars.approved ? "success" : "info" },
      );
      void queryClient.invalidateQueries({ queryKey: ["devbox-lan-requests", host.id, agentId] });
    },
    onError: (err, vars) => setErrors((prev) => ({ ...prev, [vars.id]: errMsg(err) })),
  });

  const requests = query.data?.requests ?? [];
  if (!LAN_ENABLED || requests.length === 0) return null;

  const handleApprove = (req: LanApprovalRequest) => {
    const parsed = parseLanRules(drafts[req.id] ?? req.proposedLanAllow.join(", "));
    const problem = validateLanRules(parsed);
    if (problem) { setErrors((prev) => ({ ...prev, [req.id]: problem })); return; }
    decideMut.mutate({ id: req.id, approved: true, lanAllow: parsed });
  };

  return (
    <View style={{ gap: 8, paddingHorizontal: 12, paddingBottom: 8 }}>
      {requests.map((req) => {
        const value = drafts[req.id] ?? req.proposedLanAllow.join(", ");
        const err = errors[req.id];
        return (
          <View key={req.id} style={{ ...cardStyle(c, c.statusWarning ?? c.accent), borderRadius: 12, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                <Icon name="Network" size={15} color={c.statusWarning ?? c.accent} />
                <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>LAN workspace approval</Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
                  {req.project}{req.branch ? ` · ${req.branch}` : ""}
                </Text>
                {req.memoryGb && req.memoryGb !== WORKER_MEMORY_DEFAULT_GB ? (
                  <Text style={{ color: c.statusWarning ?? c.accent, fontSize: 12, fontWeight: "600", flexShrink: 0 }}>
                    {req.memoryGb}G
                  </Text>
                ) : null}
              </View>
            </View>
            <Text style={{ color: c.foreground, fontSize: 13 }}>{req.reason}</Text>
            <View style={{ gap: 4 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
                Allowed LAN rules (editable before approval)
              </Text>
              <TextInput
                value={value}
                onChangeText={(text) => {
                  setDrafts((prev) => ({ ...prev, [req.id]: text }));
                  if (err) setErrors(({ [req.id]: _drop, ...rest }) => rest);
                }}
                placeholder="private, 10.1.1.1:tcp:22, 10.1.1.2:icmp"
                placeholderTextColor={c.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={textInputStyle(c)}
              />
              {err ? <Text style={{ color: c.statusDanger, fontSize: 12 }}>{err}</Text> : null}
            </View>
            <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
              <PillButton c={c} label="Deny" variant="secondary" size="xs" disabled={decideMut.isPending} onPress={() => decideMut.mutate({ id: req.id, approved: false })} />
              <PillButton c={c} label="Approve & create" variant="primary" size="xs" disabled={decideMut.isPending} onPress={() => handleApprove(req)} />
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
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 12 }} keyboardShouldPersistTaps="handled">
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
  return (
    <Icon
      name={failed ? "AlertTriangle" : activeOrOutdated ? "RefreshCw" : "Box"}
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
  const isRunning = useWorkspace(workspaceId, (w) => w.indicator === "running");

  const queryKey = sandboxQueryKey(host.id, workspaceId);
  const query = useQuery({
    queryKey,
    queryFn: () => getStatus({ workspaceId, fresh: true }),
    refetchOnMount: "always",
    refetchInterval: (q) => (q.state.data?.sandbox?.rebuild?.status === "running" ? 2_000 : false),
  });
  const sandbox = query.data?.sandbox ?? null;

  const [selectedMemGb, setSelectedMemGb] = useState<number | null>(null);
  const [lanDraft, setLanDraft] = useState("");
  const [lanErr, setLanErr] = useState<string | null>(null);
  const [editingMem, setEditingMem] = useState(false);
  const [editingLan, setEditingLan] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const dirtyRef = useRef(false);
  const watchedRebuildRef = useRef<{ startedAt: string; changed: boolean; local: boolean } | null>(null);

  useEffect(() => {
    if (!sandbox || dirtyRef.current) return;
    setSelectedMemGb(sandbox.memoryMb ? Math.round(sandbox.memoryMb / 1024) : WORKER_MEMORY_DEFAULT_GB);
    setLanDraft(sandbox.lanAllow.join(", "));
    setLanErr(null);
  }, [sandbox?.instance, sandbox?.memoryMb, sandbox?.lanAllow.join(",")]);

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
    mutationFn: (payload: { memoryGb?: number; lanAllow?: string[] }) =>
      rebuildSandbox({ workspaceId, ...payload }),
    onSuccess: (res, vars) => {
      const changed = vars.memoryGb !== undefined || vars.lanAllow !== undefined;
      if (res.sandbox.rebuild?.status === "running") {
        watchedRebuildRef.current = { startedAt: res.sandbox.rebuild.startedAt, changed, local: true };
      }
      queryClient.setQueryData(queryKey, { sandbox: res.sandbox });
    },
  });

  const isRebuilding = rebuildMut.isPending || isServerRebuilding;

  const popoverWidthStyle = layout.compact ? undefined : { width: 316 };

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
  const lanChanged = showLan && !sameRules(parsedLan, sandbox.lanAllow);
  const lanBlockedByPolicy = !LAN_ENABLED && parsedLan.length > 0;
  const hasChanges = memChanged || lanChanged;
  const lanSummary = parsedLan.length === 0 ? "Off" : parsedLan.length === 1 && parsedLan[0] === "private" ? "Private" : parsedLan.join(", ");
  const modeLabel = sandbox.mode === "full" ? "FULL" : sandbox.mode === "bot" ? "BOT" : "WORKER";
  const currentImageInfo = [shortDate(sandbox.imageBuilt), shortDigest(sandbox.imageDigest)].filter(Boolean).join(" · ");
  const latestImageInfo = [shortDate(sandbox.latestImageBuilt), shortDigest(sandbox.latestImageDigest)].filter(Boolean).join(" · ");

  const updateReasons = [
    ...(sandbox.recipeOutdated ? ["Image recipe updated"] : []),
    ...(sandbox.configOutdated ? ["Sandbox config or rules updated"] : []),
  ];

  const setLanValue = (value: string, collapse = false) => {
    dirtyRef.current = true;
    setLanDraft(value);
    setLanErr(null);
    if (collapse) setEditingLan(false);
  };

  const closeLanEditor = () => {
    if (parsedLan.length > 0) {
      const problem = validateLanRules(parsedLan);
      if (problem) { setLanErr(problem); return; }
    }
    setLanErr(null);
    setEditingLan(false);
  };

  const handleRebuild = () => {
    if (isRebuilding || lanBlockedByPolicy) return;
    if (LAN_ENABLED && parsedLan.length > 0) {
      const problem = validateLanRules(parsedLan);
      if (problem) { setLanErr(problem); setEditingLan(true); return; }
    }
    setLanErr(null);
    rebuildMut.mutate({
      ...(memChanged ? { memoryGb: effectiveMemGb } : {}),
      ...(lanChanged ? { lanAllow: parsedLan } : {}),
    });
  };

  const actionLabel = isRebuilding
    ? (elapsedSec > 0 ? `Rebuilding… (${elapsedSec}s)` : "Rebuilding…")
    : hasChanges
      ? "Apply & rebuild"
      : needsUpdate
        ? "Update microVM"
        : "Rebuild microVM";

  const rebuildError = rebuildMut.isError
    ? errMsg(rebuildMut.error)
    : (rebuildState?.status === "failed" ? (rebuildState.error ?? "Rebuild failed.") : null);

  return (
    <View style={{ flex: 1, minHeight: 0, ...popoverWidthStyle }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 12 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Box" size={15} color={c.foreground} />
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Sandbox</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ backgroundColor: c.surface2, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>{modeLabel}</Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{sandbox.state}</Text>
          </View>
        </View>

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

        {showLan ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", flexShrink: 0 }}>LAN access</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                <Text style={{ color: lanChanged ? yellow : c.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1 }} numberOfLines={1}>
                  {lanSummary}
                </Text>
                {LAN_ENABLED ? (
                  <PillButton
                    c={c}
                    icon={editingLan ? "ChevronUp" : "Pencil"}
                    variant="outline"
                    size="xs"
                    accessibilityLabel={editingLan ? "Collapse LAN editor" : "Edit LAN access rules"}
                    disabled={isRebuilding}
                    onPress={() => (editingLan ? closeLanEditor() : setEditingLan(true))}
                  />
                ) : parsedLan.length > 0 ? (
                  <PillButton
                    c={c}
                    label="Off"
                    variant="outline"
                    size="xs"
                    accessibilityLabel="Clear LAN access rules"
                    disabled={isRebuilding}
                    onPress={() => setLanValue("")}
                  />
                ) : null}
              </View>
            </View>
            {lanBlockedByPolicy ? (
              <Text style={{ color: yellow, fontSize: 11 }}>
                LAN access is disabled by host policy. Set to Off to rebuild.
              </Text>
            ) : null}
            {LAN_ENABLED && editingLan ? (
              <View style={{ gap: 10 }}>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <PillButton
                    c={c}
                    label="Off"
                    variant={lanDraft.trim() === "" ? "secondary" : "outline"}
                    size="xs"
                    disabled={isRebuilding}
                    onPress={() => setLanValue("", true)}
                  />
                  <PillButton
                    c={c}
                    label="Private"
                    variant={lanDraft.trim().toLowerCase() === "private" ? "secondary" : "outline"}
                    size="xs"
                    disabled={isRebuilding}
                    onPress={() => setLanValue("private", true)}
                  />
                </View>
                <TextInput
                  value={lanDraft}
                  onChangeText={(text) => setLanValue(text)}
                  onSubmitEditing={closeLanEditor}
                  placeholder="private | IP/CIDR[:proto[:port]]"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoFocus
                  returnKeyType="done"
                  editable={!isRebuilding}
                  style={textInputStyle(c, 12)}
                />
                {lanErr ? <Text style={{ color: c.statusDanger, fontSize: 11 }}>{lanErr}</Text> : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {isRunning && !isRebuilding ? (
          <View style={{ ...cardStyle(c, yellow), padding: 9, flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="AlertTriangle" size={14} color={yellow} />
            <Text style={{ color: c.foreground, fontSize: 12, flex: 1 }}>
              An agent is currently running and will be interrupted.
            </Text>
          </View>
        ) : null}

        <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
          {"Preserves workspace data and sessions.\nResets system packages, Docker, and forwarded ports."}
        </Text>

        {rebuildError ? (
          <View style={{ ...cardStyle(c, c.statusDanger), padding: 9 }}>
            <Text style={{ color: c.statusDanger, fontSize: 12 }}>{rebuildError}</Text>
          </View>
        ) : null}

        <PillButton
          c={c}
          icon="RefreshCw"
          label={actionLabel}
          variant="primary"
          size="sm"
          flex
          disabled={isRebuilding || lanBlockedByPolicy}
          onPress={handleRebuild}
        />
      </ScrollView>
    </View>
  );
}

export default function contribute(client: PluginClientContext) {
  const disposers = [
    client.addNewWorkspaceItem({ id: "sandbox-controls", Component: SandboxControlsField }),
    ...(LAN_ENABLED ? [client.addChatFooterItem({ id: "lan-approval", Component: LanApprovalFooter })] : []),
    client.addComposerItem({ id: "ask-questions", Component: AskQuestionsToggle }),
    client.addWorkspaceRowBadgeItem({ id: "sandbox-profile-badge", title: "Sandbox profile", icon: "Shield", Component: SandboxProfileBadge }),
    client.addScreen({ id: "projects", title: "Projects", Component: ProjectsScreen }),
    client.addSidebarFooterItem({ id: "projects", title: "Projects", Component: ProjectsSidebarItem }),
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
