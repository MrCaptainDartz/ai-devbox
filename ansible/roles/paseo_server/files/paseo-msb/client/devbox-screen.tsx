import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DevboxAgentsTab } from "./devbox-agents";
import { DevboxForgesTab } from "./devbox-forges";
import { DevboxHealthTab } from "./devbox-health";
import { DevboxProjectsTab } from "./devbox-projects";
import { DevboxSecretsTab } from "./devbox-secrets";
import { DevboxSettingsTab } from "./devbox-settings";
import { DevboxSkillsTab } from "./devbox-skills";
import { PillButton } from "./ui";

type DevboxTab = "projects" | "forges" | "secrets" | "agents" | "skills" | "health" | "settings";

const DEVBOX_TABS: readonly { id: DevboxTab; label: string; icon: string }[] = [
  { id: "projects", label: "Projects", icon: "FolderGit2" },
  { id: "forges", label: "Forges", icon: "GitBranch" },
  { id: "secrets", label: "Secrets", icon: "KeyRound" },
  { id: "agents", label: "Agents", icon: "Bot" },
  { id: "skills", label: "Skills", icon: "BookOpen" },
  { id: "health", label: "Health", icon: "Activity" },
  { id: "settings", label: "Settings", icon: "Settings" },
];

export function DevboxSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Boxes"
      active={currentScreen?.screenId === "devbox"}
      onPress={() => openScreen({ screenId: "devbox" })}
    />
  );
}

export function DevboxScreen(props: PluginScreenProps) {
  const { theme, host, layout } = props;
  const c = theme.colors;
  const [activeTab, setActiveTab] = useState<DevboxTab>("projects");
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<DevboxTab | null>(null);
  const pad = layout.compact ? 14 : 24;

  useEffect(() => {
    setSettingsDirty(false);
    setPendingTab(null);
  }, [host.id]);

  const handleSelectTab = (next: DevboxTab) => {
    if (next === activeTab) return;
    if (activeTab === "settings" && settingsDirty) {
      setPendingTab(next);
      return;
    }
    setActiveTab(next);
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, borderBottomColor: c.border, borderBottomWidth: 1 }}
        contentContainerStyle={{
          flexDirection: "row",
          paddingHorizontal: pad,
          gap: layout.compact ? 14 : 24,
        }}
      >
        {DEVBOX_TABS.map((t) => {
          const active = activeTab === t.id;
          return (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => handleSelectTab(t.id)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingVertical: 11,
                borderBottomWidth: 2,
                borderBottomColor: active ? c.accent : "transparent",
                marginBottom: -1,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Icon name={t.icon} size={14} color={active ? c.foreground : c.foregroundMuted} />
              <Text
                numberOfLines={1}
                style={{
                  color: active ? c.foreground : c.foregroundMuted,
                  fontSize: 13,
                  fontWeight: active ? "600" : "500",
                }}
              >
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View key={host.id} style={{ flex: 1 }}>
        {activeTab === "projects" ? (
          <DevboxProjectsTab theme={theme} host={host} layout={layout} />
        ) : activeTab === "forges" ? (
          <DevboxForgesTab theme={theme} host={host} layout={layout} />
        ) : activeTab === "secrets" ? (
          <DevboxSecretsTab theme={theme} host={host} layout={layout} />
        ) : activeTab === "agents" ? (
          <DevboxAgentsTab theme={theme} host={host} layout={layout} />
        ) : activeTab === "skills" ? (
          <DevboxSkillsTab theme={theme} host={host} layout={layout} />
        ) : activeTab === "health" ? (
          <DevboxHealthTab theme={theme} host={host} layout={layout} />
        ) : (
          <DevboxSettingsTab {...props} onDirtyChange={setSettingsDirty} />
        )}
      </View>

      <Modal
        title="Unsaved changes"
        open={pendingTab !== null}
        onOpenChange={(open) => { if (!open) setPendingTab(null); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              You have unsaved settings. Discard your changes and switch tabs?
            </Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex onPress={() => setPendingTab(null)} />
              <PillButton
                c={c}
                label="Discard"
                variant="danger"
                size="md"
                flex
                onPress={() => {
                  const target = pendingTab;
                  setPendingTab(null);
                  setSettingsDirty(false);
                  if (target) setActiveTab(target);
                }}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
