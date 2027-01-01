import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DevboxAgentsTab } from "./devbox-agents";
import { DevboxForgesTab } from "./devbox-forges";
import { DevboxHealthTab } from "./devbox-health";
import { DevboxProjectsTab } from "./devbox-projects";
import { DevboxSecretsTab } from "./devbox-secrets";
import { DevboxSettingsTab } from "./devbox-settings";

type DevboxTab = "projects" | "forges" | "secrets" | "agents" | "health" | "settings";

const DEVBOX_TABS: readonly { id: DevboxTab; label: string; icon: string }[] = [
  { id: "projects", label: "Projects", icon: "FolderGit2" },
  { id: "forges", label: "Forges", icon: "GitBranch" },
  { id: "secrets", label: "Secrets", icon: "KeyRound" },
  { id: "agents", label: "Agents", icon: "Bot" },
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

export function DevboxScreen({ theme, host, layout }: PluginScreenProps) {
  const c = theme.colors;
  const [activeTab, setActiveTab] = useState<DevboxTab>("projects");
  const pad = layout.compact ? 14 : 24;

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
              onPress={() => setActiveTab(t.id)}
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

      {activeTab === "projects" ? (
        <DevboxProjectsTab theme={theme} host={host} layout={layout} />
      ) : activeTab === "forges" ? (
        <DevboxForgesTab theme={theme} host={host} layout={layout} />
      ) : activeTab === "secrets" ? (
        <DevboxSecretsTab theme={theme} host={host} layout={layout} />
      ) : activeTab === "agents" ? (
        <DevboxAgentsTab theme={theme} host={host} layout={layout} />
      ) : activeTab === "health" ? (
        <DevboxHealthTab theme={theme} host={host} layout={layout} />
      ) : (
        <DevboxSettingsTab theme={theme} host={host} layout={layout} />
      )}
    </View>
  );
}
