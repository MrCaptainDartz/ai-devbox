import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { listSecretsRpc } from "../shared/secrets";

export type Colors = PluginScreenProps["theme"]["colors"];

export const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const textInputStyle = (c: Colors, fontSize = 13) => ({
  backgroundColor: c.surface2,
  color: c.foreground,
  borderColor: c.border,
  borderWidth: 1,
  borderRadius: 10,
  paddingHorizontal: 12,
  paddingVertical: fontSize > 13 ? 10 : 9,
  fontSize,
});

export const cardStyle = (c: Colors, borderColor?: string) => ({
  backgroundColor: c.surface1,
  borderColor: borderColor ?? c.border,
  borderWidth: 1,
  borderRadius: 10,
  padding: 12,
});

export const rowCardStyle = (c: Colors, compact: boolean) => ({
  backgroundColor: c.surface0,
  borderColor: c.border,
  borderWidth: 1,
  borderRadius: 12,
  paddingHorizontal: 16,
  paddingVertical: 14,
  flexDirection: (compact ? "column" : "row") as "column" | "row",
  alignItems: (compact ? "stretch" : "center") as "stretch" | "center",
  justifyContent: "space-between" as const,
  gap: 12,
});

export function TagPill({
  c,
  label,
  color,
  size = "xs",
}: {
  c: Colors;
  label: string;
  color?: string;
  size?: "xs" | "sm";
}) {
  return (
    <View
      style={{
        backgroundColor: c.surface1,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: size === "sm" ? 10 : 8,
        paddingVertical: size === "sm" ? 3 : 2,
      }}
    >
      <Text style={{ color: color ?? c.foregroundMuted, fontSize: size === "sm" ? 12 : 11, fontWeight: "500" }}>
        {label}
      </Text>
    </View>
  );
}

export function TabStateCard({
  c,
  tone = "muted",
  icon,
  title,
  message,
  action,
}: {
  c: Colors;
  tone?: "muted" | "danger";
  icon?: string;
  title?: string;
  message: string;
  action?: ReactNode;
}) {
  const isDanger = tone === "danger";
  return (
    <View
      style={{
        borderColor: isDanger ? c.statusDanger : c.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: title ? 32 : 24,
        alignItems: "center",
        gap: 10,
      }}
    >
      {icon ? <Icon name={icon} size={24} color={c.foregroundMuted} /> : null}
      {title ? <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{title}</Text> : null}
      <Text style={{ color: isDanger ? c.statusDanger : c.foregroundMuted, fontSize: 13, textAlign: "center" }}>
        {message}
      </Text>
      {action}
    </View>
  );
}

export function PillButton({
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
        maxWidth: "100%",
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
        <Text style={{ color: fg, fontSize, fontWeight: variant === "primary" || variant === "danger" ? "600" : "500", flexShrink: 1 }} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function CompactSwitch({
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

const FORGE_LABELS: Record<string, string> = { all: "All", public: "Public", github: "GitHub", gitlab: "GitLab" };
export function forgeLabel(name: string): string {
  return FORGE_LABELS[name] ?? (name ? name[0].toUpperCase() + name.slice(1) : name);
}

export const secretsQueryKey = (hostId: string) => ["devbox-secrets", hostId] as const;

export function useDevboxSecrets(hostId: string, enabled = true) {
  const listSecrets = useRpc(listSecretsRpc);
  return useQuery({
    queryKey: secretsQueryKey(hostId),
    queryFn: () => listSecrets({}),
    enabled,
    staleTime: 15_000,
  });
}
