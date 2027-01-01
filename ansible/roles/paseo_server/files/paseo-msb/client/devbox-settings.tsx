import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { WORKER_MEMORY_PRESETS_GB } from "../shared/config";
import {
  getSettingsRpc,
  PI_THINKING_LEVELS,
  updateSettingsRpc,
  type DevboxSettings,
  type PiThinkingLevel,
} from "../shared/settings";
import { cardStyle, errMsg, PillButton, TabStateCard, textInputStyle } from "./ui";

const THINKING_LABELS: Record<PiThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

export function settingsQueryKey(hostId: string) {
  return ["devbox-settings", hostId] as const;
}

export function DevboxSettingsTab({
  theme,
  host,
  layout,
  onDirtyChange,
}: PluginScreenProps & { onDirtyChange?: (dirty: boolean) => void }) {
  const c = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();
  const getSettings = useRpc(getSettingsRpc);
  const updateSettings = useRpc(updateSettingsRpc);

  const settingsQuery = useQuery({
    queryKey: settingsQueryKey(host.id),
    queryFn: () => getSettings({}),
    staleTime: 30_000,
  });

  const [gitName, setGitName] = useState("");
  const [gitEmail, setGitEmail] = useState("");
  const [idleStr, setIdleStr] = useState("30");
  const [defaultMemGb, setDefaultMemGb] = useState<number>(WORKER_MEMORY_PRESETS_GB[0] ?? 4);
  const [piThinking, setPiThinking] = useState<PiThinkingLevel | null>(null);
  const [initializedHost, setInitializedHost] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);

  const applyFromServer = (data: DevboxSettings) => {
    setGitName(data.gitUserName);
    setGitEmail(data.gitUserEmail);
    setIdleStr(String(data.idleStopMinutes));
    setDefaultMemGb(data.defaultMemoryGb);
    setPiThinking(data.piDefaultThinkingLevel);
    setFormErr(null);
  };

  useEffect(() => {
    if (settingsQuery.data && initializedHost !== host.id) {
      applyFromServer(settingsQuery.data);
      setInitializedHost(host.id);
    }
  }, [settingsQuery.data, host.id, initializedHost]);

  const saveMut = useMutation({
    mutationFn: updateSettings,
    onSuccess: (updated) => {
      queryClient.setQueryData(settingsQueryKey(host.id), updated);
      applyFromServer(updated);
      toast.show("Devbox settings saved", { variant: "success" });
    },
    onError: (err) => {
      setFormErr(errMsg(err));
      toast.error(errMsg(err));
    },
  });

  const data = settingsQuery.data;
  const parsedIdle = idleStr.trim() === "" ? NaN : Number(idleStr.trim());
  const nameDirty = Boolean(data && gitName.trim() !== data.gitUserName);
  const emailDirty = Boolean(data && gitEmail.trim() !== data.gitUserEmail);
  const idleDirty = Boolean(data && parsedIdle !== data.idleStopMinutes);
  const memDirty = Boolean(data && defaultMemGb !== data.defaultMemoryGb);
  const piDirty = Boolean(data && data.gatewayEnabled && piThinking !== null && piThinking !== data.piDefaultThinkingLevel);
  const dirty = nameDirty || emailDirty || idleDirty || memDirty || piDirty;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const onSave = () => {
    if (!data || !dirty) return;
    setFormErr(null);
    const patch: Parameters<typeof updateSettings>[0] = {};
    if (nameDirty) {
      const trimmedName = gitName.trim();
      if (!trimmedName || trimmedName.length > 80 || trimmedName.startsWith("-")) {
        setFormErr("Git author name must be 1..80 characters and not start with '-'.");
        return;
      }
      patch.gitUserName = trimmedName;
    }
    if (emailDirty) {
      const trimmedEmail = gitEmail.trim();
      if (!trimmedEmail || trimmedEmail.length > 120 || trimmedEmail.startsWith("-") || !trimmedEmail.includes("@") || /\s/.test(trimmedEmail)) {
        setFormErr("Git author email must be a valid email address (max 120 characters).");
        return;
      }
      patch.gitUserEmail = trimmedEmail;
    }
    if (idleDirty) {
      if (!Number.isInteger(parsedIdle) || (parsedIdle !== 0 && (parsedIdle < 5 || parsedIdle > 1440))) {
        setFormErr("Auto-sleep must be 0 (disabled) or between 5 and 1440 minutes.");
        return;
      }
      patch.idleStopMinutes = parsedIdle;
    }
    if (memDirty) {
      patch.defaultMemoryGb = defaultMemGb;
    }
    if (piDirty && piThinking) {
      patch.piDefaultThinkingLevel = piThinking;
    }
    saveMut.mutate(patch);
  };

  const pad = layout.compact ? 14 : 24;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding: pad, gap: 16 }}
    >
      <View
        style={{
          flexDirection: layout.compact ? "column" : "row",
          alignItems: layout.compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "600" }}>Devbox settings</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            Defaults for new workspaces, idle auto-sleep, and Pi thinking level.
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {dirty ? (
            <PillButton
              c={c}
              label="Reset"
              variant="outline"
              disabled={saveMut.isPending}
              onPress={() => { if (data) applyFromServer(data); }}
            />
          ) : null}
          <PillButton
            c={c}
            icon="Save"
            label={saveMut.isPending ? "Saving…" : "Save changes"}
            variant="primary"
            disabled={!dirty || saveMut.isPending}
            onPress={onSave}
          />
        </View>
      </View>

      {formErr ? (
        <View style={{ ...cardStyle(c, c.statusDanger), flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="AlertTriangle" size={14} color={c.statusDanger} />
          <Text style={{ color: c.statusDanger, fontSize: 12, flex: 1 }}>{formErr}</Text>
        </View>
      ) : null}

      {settingsQuery.isPending && !data ? (
        <TabStateCard c={c} message="Loading Devbox settings…" />
      ) : settingsQuery.isError && !data ? (
        <TabStateCard
          c={c}
          tone="danger"
          message={`Failed to load settings: ${errMsg(settingsQuery.error)}`}
          action={<PillButton c={c} label="Retry" onPress={() => void settingsQuery.refetch()} />}
        />
      ) : data ? (
        <View style={{ gap: 16 }}>
          <View style={{ ...cardStyle(c), padding: 16, gap: 12 }}>
            <View style={{ gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Git author</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                Applied to newly created repository workspaces.
              </Text>
            </View>
            <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 12 }}>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Name</Text>
                <TextInput
                  value={gitName}
                  onChangeText={(v) => { setGitName(v); setFormErr(null); }}
                  placeholder="Devbox Agent"
                  placeholderTextColor={c.foregroundMuted}
                  editable={!saveMut.isPending}
                  style={textInputStyle(c)}
                />
              </View>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Email</Text>
                <TextInput
                  value={gitEmail}
                  onChangeText={(v) => { setGitEmail(v); setFormErr(null); }}
                  placeholder="devbox-agent@local"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!saveMut.isPending}
                  style={textInputStyle(c)}
                />
              </View>
            </View>
          </View>

          <View style={{ ...cardStyle(c), padding: 16, gap: 14 }}>
            <View style={{ gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Workspaces</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                Default RAM for new Workers and idle timeout before automatic sleep.
              </Text>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
                Idle auto-sleep (minutes, 0 = disabled)
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <TextInput
                  value={idleStr}
                  onChangeText={(v) => { setIdleStr(v.replace(/[^0-9]/g, "")); setFormErr(null); }}
                  placeholder="30"
                  placeholderTextColor={c.foregroundMuted}
                  keyboardType="number-pad"
                  editable={!saveMut.isPending}
                  style={{ ...textInputStyle(c), width: 120 }}
                />
                <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>
                  Applies to Workers and Full Access without Keep alive.
                </Text>
              </View>
            </View>

            {WORKER_MEMORY_PRESETS_GB.length > 0 ? (
              <View style={{ gap: 8 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Default Worker RAM</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {WORKER_MEMORY_PRESETS_GB.map((gb) => {
                    const selected = defaultMemGb === gb;
                    return (
                      <Pressable
                        key={gb}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        disabled={saveMut.isPending}
                        onPress={() => { setDefaultMemGb(gb); setFormErr(null); }}
                        style={({ pressed }) => ({
                          backgroundColor: selected ? c.accent : c.surface2,
                          borderColor: selected ? c.accent : c.border,
                          borderWidth: 1,
                          borderRadius: 999,
                          paddingHorizontal: 14,
                          paddingVertical: 7,
                          opacity: saveMut.isPending ? 0.5 : pressed ? 0.8 : 1,
                        })}
                      >
                        <Text
                          style={{
                            color: selected ? c.accentForeground : c.foreground,
                            fontSize: 13,
                            fontWeight: selected ? "600" : "500",
                          }}
                        >
                          {gb} GB
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </View>

          {data.gatewayEnabled ? (
            <View style={{ ...cardStyle(c), padding: 16, gap: 12 }}>
              <View style={{ gap: 2 }}>
                <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Pi agent</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                  Default thinking level for new Pi sessions (Sleep & Wake running workspaces to apply).
                </Text>
              </View>
              {data.piDefaultThinkingLevel === null && piThinking === null ? (
                <Text style={{ color: c.statusWarning, fontSize: 12 }}>
                  Could not read current Pi thinking level from gateway. Select a level to override it.
                </Text>
              ) : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {PI_THINKING_LEVELS.map((lvl) => {
                  const selected = piThinking === lvl;
                  return (
                    <Pressable
                      key={lvl}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      disabled={saveMut.isPending}
                      onPress={() => { setPiThinking(lvl); setFormErr(null); }}
                      style={({ pressed }) => ({
                        backgroundColor: selected ? c.accent : c.surface2,
                        borderColor: selected ? c.accent : c.border,
                        borderWidth: 1,
                        borderRadius: 999,
                        paddingHorizontal: 14,
                        paddingVertical: 7,
                        opacity: saveMut.isPending ? 0.5 : pressed ? 0.8 : 1,
                      })}
                    >
                      <Text
                        style={{
                          color: selected ? c.accentForeground : c.foreground,
                          fontSize: 13,
                          fontWeight: selected ? "600" : "500",
                        }}
                      >
                        {THINKING_LABELS[lvl]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}
