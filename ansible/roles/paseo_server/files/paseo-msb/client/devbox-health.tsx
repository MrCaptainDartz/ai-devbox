import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Modal as RNModal, Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import {
  getHealthRpc,
  purgeArchivesRpc,
  rebootHostRpc,
  rebuildOutdatedRpc,
  refreshImageRpc,
  sleepWorkspaceRpc,
  type DiskUsage,
  type RebuildMode,
  type RebuildScope,
  type ServiceHealth,
} from "../shared/health";
import { cardStyle, type Colors, errMsg, PillButton, rowCardStyle, TabStateCard, TagPill } from "./ui";

type TabProps = Pick<PluginScreenProps, "theme" | "host" | "layout">;

function formatMb(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatRelativeIso(iso?: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function clampPct(used: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

function UsageBar({ c, pct, color }: { c: Colors; pct: number; color: string }) {
  return (
    <View style={{ height: 6, borderRadius: 999, backgroundColor: c.surface2, overflow: "hidden" }}>
      <View style={{ height: 6, borderRadius: 999, width: `${pct}%`, backgroundColor: color }} />
    </View>
  );
}

function MetricCard({
  c, icon, title, value, subtitle, pct, barColor,
}: {
  c: Colors; icon: string; title: string; value: string; subtitle: string; pct?: number; barColor?: string;
}) {
  return (
    <View style={[cardStyle(c), { flex: 1, minWidth: 0, gap: 8 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name={icon} size={14} color={c.foregroundMuted} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{title}</Text>
        </View>
        {pct !== undefined ? (
          <Text style={{ color: barColor ?? c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{pct}%</Text>
        ) : null}
      </View>
      <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "700" }}>{value}</Text>
      {pct !== undefined ? <UsageBar c={c} pct={pct} color={barColor ?? c.accent} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{subtitle}</Text>
    </View>
  );
}

function diskTone(c: Colors, d: DiskUsage): string {
  const availGb = d.availMb / 1024;
  const pct = clampPct(d.usedMb, d.totalMb);
  if ((d.minFreeGb !== undefined && availGb < d.minFreeGb) || pct >= 90) return c.statusDanger;
  if ((d.minFreeGb !== undefined && availGb < d.minFreeGb * 1.5) || pct >= 80) return c.statusWarning;
  return c.accent;
}

function serviceBadge(c: Colors, s: ServiceHealth): { label: string; color: string } {
  if (s.state === "unknown") return { label: "Unknown", color: c.foregroundMuted };
  if (s.state === "failed") return { label: "Failed", color: c.statusDanger };
  if (s.isOneshot) {
    if (s.state === "activating" || s.state === "active") return { label: "Running", color: c.accent };
    if (s.result === "success" && s.lastRunIso) return { label: "OK", color: c.statusSuccess };
    if (s.result && s.result !== "success") return { label: "Failed", color: c.statusDanger };
    return { label: "Idle", color: c.foregroundMuted };
  }
  if (s.state === "active") return { label: "Running", color: c.statusSuccess };
  if (s.state === "activating") return { label: "Starting", color: c.statusWarning };
  return { label: "Stopped", color: c.statusDanger };
}

type SplitMenuRect = { x: number; y: number; width: number; height: number };

function SplitActionButton({
  c, icon, iconTint, label, primaryDisabled, menuDisabled, onPress, menuItem,
}: {
  c: Colors;
  icon: string;
  iconTint?: string;
  label: string;
  primaryDisabled?: boolean;
  menuDisabled?: boolean;
  onPress: () => void;
  menuItem: { icon: string; label: string; hint: string; onPress: () => void };
}) {
  const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
  const containerRef = useRef<View>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [anchor, setAnchor] = useState<SplitMenuRect | null>(null);

  useEffect(() => {
    if (menuDisabled) setMenuOpen(false);
  }, [menuDisabled]);

  useEffect(() => {
    if (!menuOpen || Platform.OS !== "web") return;
    const target = globalThis as typeof globalThis & {
      addEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
      removeEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
    };
    const onKeyDown = (event: { key?: string }) => { if (event.key === "Escape") setMenuOpen(false); };
    target.addEventListener?.("keydown", onKeyDown);
    return () => target.removeEventListener?.("keydown", onKeyDown);
  }, [menuOpen]);

  const openMenu = () => {
    const node = containerRef.current;
    if (!node?.measureInWindow) { setAnchor(null); setMenuOpen(true); return; }
    node.measureInWindow((x, y, width, height) => {
      setAnchor(width > 0 && height > 0 ? { x, y, width, height } : null);
      setMenuOpen(true);
    });
  };

  const menuWidth = Math.min(270, Math.max(200, viewportWidth - 24));
  const left = anchor
    ? Math.max(12, Math.min(anchor.x + anchor.width - menuWidth, viewportWidth - menuWidth - 12))
    : Math.max(12, (viewportWidth - menuWidth) / 2);
  const top = anchor
    ? Math.max(12, Math.min(anchor.y + anchor.height + 6, viewportHeight - 84))
    : Math.max(12, (viewportHeight - 72) / 2);

  return (
    <>
      <View
        ref={containerRef}
        collapsable={false}
        style={{
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: c.surface1,
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 999,
          overflow: "hidden",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          disabled={primaryDisabled}
          onPress={onPress}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingLeft: 10,
            paddingRight: 8,
            paddingVertical: 5,
            backgroundColor: pressed && !primaryDisabled ? c.surface2 : "transparent",
            opacity: primaryDisabled ? 0.45 : 1,
          })}
        >
          <Icon name={icon} size={12} color={iconTint ?? c.foregroundMuted} />
          <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }} numberOfLines={1}>
            {label}
          </Text>
        </Pressable>
        <View style={{ width: 1, alignSelf: "stretch", backgroundColor: c.border }} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`More options for ${label}`}
          disabled={menuDisabled}
          onPress={openMenu}
          style={({ pressed }) => ({
            paddingHorizontal: 7,
            paddingVertical: 5,
            justifyContent: "center",
            alignItems: "center",
            backgroundColor: (menuOpen || pressed) && !menuDisabled ? c.surface2 : "transparent",
            opacity: menuDisabled ? 0.45 : 1,
          })}
        >
          <Icon name="ChevronDown" size={12} color={c.foregroundMuted} />
        </Pressable>
      </View>

      {menuOpen ? (
        <RNModal transparent visible animationType="none" onRequestClose={() => setMenuOpen(false)} statusBarTranslucent>
          <View style={{ flex: 1 }}>
            <Pressable
              accessibilityLabel="Close menu"
              onPress={() => setMenuOpen(false)}
              style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
            />
            <View
              style={{
                position: "absolute",
                top,
                left,
                width: menuWidth,
                backgroundColor: c.surface1,
                borderColor: c.border,
                borderWidth: 1,
                borderRadius: 10,
                padding: 4,
                elevation: 24,
                shadowColor: "#000",
                shadowOpacity: 0.25,
                shadowRadius: 14,
                shadowOffset: { width: 0, height: 6 },
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={menuItem.label}
                onPress={() => { setMenuOpen(false); menuItem.onPress(); }}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: 7,
                  backgroundColor: pressed ? c.surface2 : "transparent",
                })}
              >
                <View style={{ paddingTop: 2 }}>
                  <Icon name={menuItem.icon} size={13} color={c.foregroundMuted} />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
                    {menuItem.label}
                  </Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
                    {menuItem.hint}
                  </Text>
                </View>
              </Pressable>
            </View>
          </View>
        </RNModal>
      ) : null}
    </>
  );
}

export function DevboxHealthTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const compact = layout.compact;
  const pad = compact ? 14 : 24;
  const toast = useToast();
  const queryClient = useQueryClient();

  const getHealth = useRpc(getHealthRpc);
  const sleepWorkspace = useRpc(sleepWorkspaceRpc);
  const purgeArchives = useRpc(purgeArchivesRpc);
  const rebuildOutdated = useRpc(rebuildOutdatedRpc);
  const refreshImage = useRpc(refreshImageRpc);
  const rebootHost = useRpc(rebootHostRpc);

  const [sleepingInst, setSleepingInst] = useState<string | null>(null);
  const [showAllRam, setShowAllRam] = useState(false);
  const [showAllDisk, setShowAllDisk] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{ scope: RebuildScope; mode: RebuildMode } | null>(null);
  const [confirmReboot, setConfirmReboot] = useState(false);
  const [dismissedRebuildAt, setDismissedRebuildAt] = useState<string | null>(null);
  const watchedRebuildRef = useRef<string | null>(null);
  const watchedPurgeRef = useRef<string | null>(null);
  const watchedImgRefreshRef = useRef(false);

  const healthKey = ["devbox-health", host.id] as const;
  const healthQuery = useQuery({
    queryKey: healthKey,
    queryFn: () => getHealth({}),
    staleTime: 10_000,
    refetchInterval: (q) => {
      const snap = q.state.data;
      if (!snap) return false;
      if (snap.rebuildAll.status === "running" || snap.purgeArchives.status === "running") return 2_500;
      const imgSvc = snap.services.find((s) => s.name === "devbox-image-refresh.service");
      if (imgSvc && (imgSvc.state === "activating" || imgSvc.state === "active")) return 4_000;
      return false;
    },
  });

  const data = healthQuery.data;
  const rebuildAll = data?.rebuildAll;
  const purgeState = data?.purgeArchives;
  const imgRefreshSvc = data?.services.find((s) => s.name === "devbox-image-refresh.service");

  useEffect(() => {
    if (!imgRefreshSvc) return;
    if (imgRefreshSvc.state === "activating" || imgRefreshSvc.state === "active") {
      watchedImgRefreshRef.current = true;
      return;
    }
    if (!watchedImgRefreshRef.current) return;
    watchedImgRefreshRef.current = false;
    void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    if (imgRefreshSvc.state === "failed" || (imgRefreshSvc.result && imgRefreshSvc.result !== "success")) {
      toast.error("Workspace image refresh failed");
    } else {
      toast.show("Workspace image refreshed", { variant: "success" });
    }
  }, [imgRefreshSvc?.state, imgRefreshSvc?.result, imgRefreshSvc?.lastRunIso, host.id, queryClient, toast]);

  useEffect(() => {
    if (!rebuildAll || !rebuildAll.startedAt) return;
    if (rebuildAll.status === "running") {
      watchedRebuildRef.current = rebuildAll.startedAt;
      return;
    }
    if (watchedRebuildRef.current !== rebuildAll.startedAt) return;
    watchedRebuildRef.current = null;
    void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    if (rebuildAll.status === "succeeded") {
      const verb = rebuildAll.mode === "rebuild" ? "Rebuilt" : "Updated";
      const noun = rebuildAll.scope === "bots"
        ? (rebuildAll.completed === 1 ? "bot" : "bots")
        : (rebuildAll.completed === 1 ? "workspace" : "workspaces");
      toast.show(`${verb} ${rebuildAll.completed} ${noun}`, { variant: "success" });
    } else if (rebuildAll.status === "failed") {
      toast.error(`${rebuildAll.mode === "rebuild" ? "Rebuild" : "Update"} finished with ${rebuildAll.failed.length} error${rebuildAll.failed.length === 1 ? "" : "s"}`);
    }
  }, [rebuildAll?.status, rebuildAll?.scope, rebuildAll?.mode, rebuildAll?.startedAt, rebuildAll?.completed, rebuildAll?.failed.length, host.id, queryClient, toast]);

  useEffect(() => {
    if (!purgeState || !purgeState.startedAt) return;
    if (purgeState.status === "running") {
      watchedPurgeRef.current = purgeState.startedAt;
      return;
    }
    if (watchedPurgeRef.current !== purgeState.startedAt) return;
    watchedPurgeRef.current = null;
    void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    if (purgeState.status === "succeeded") {
      toast.show(
        purgeState.purgedArchives > 0
          ? `Purged ${purgeState.purgedArchives} archived workspace${purgeState.purgedArchives === 1 ? "" : "s"}`
          : "Image cache pruned (no archived workspaces)",
        { variant: "success" },
      );
    } else if (purgeState.status === "failed") {
      toast.error(purgeState.error || "Failed to purge archived workspaces");
    }
  }, [purgeState?.status, purgeState?.startedAt, purgeState?.purgedArchives, purgeState?.failedArchives, purgeState?.error, host.id, queryClient, toast]);

  const sleepMut = useMutation({
    mutationFn: async (instance: string) => {
      setSleepingInst(instance);
      return sleepWorkspace({ instance });
    },
    onSuccess: () => {
      toast.show("Workspace put to sleep", { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: healthKey });
      void queryClient.invalidateQueries({ queryKey: ["devbox-sandbox-status", host.id] });
    },
    onError: (err) => toast.error(errMsg(err)),
    onSettled: () => setSleepingInst(null),
  });

  const purgeMut = useMutation({
    mutationFn: () => purgeArchives({}),
    onSuccess: (state) => {
      setConfirmPurge(false);
      if (state.status === "running" && state.startedAt) {
        watchedPurgeRef.current = state.startedAt;
        toast.show("Purging archived workspaces…", { variant: "info" });
      }
      void queryClient.invalidateQueries({ queryKey: healthKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const rebuildAllMut = useMutation({
    mutationFn: (req: { scope: RebuildScope; mode: RebuildMode }) => rebuildOutdated(req),
    onSuccess: (state, req) => {
      setConfirmAction(null);
      setDismissedRebuildAt(null);
      const effectiveScope = state.scope ?? req.scope;
      const effectiveMode = state.mode ?? req.mode;
      const isBots = effectiveScope === "bots";
      const isRebuild = effectiveMode === "rebuild";
      if (state.status === "running" && state.startedAt) {
        watchedRebuildRef.current = state.startedAt;
        const noun = isBots ? (state.total === 1 ? "bot" : "bots") : (state.total === 1 ? "workspace" : "workspaces");
        toast.show(
          isRebuild
            ? `Rebuilding ${state.total} ${noun}…`
            : `Updating ${state.total} outdated ${noun}…`,
          { variant: "info" },
        );
      } else if (state.status === "idle") {
        toast.show(
          isRebuild
            ? (isBots ? "No active bots to rebuild" : "No active workspaces to rebuild")
            : (isBots ? "All bots are already up to date" : "All workspaces are already up to date"),
          { variant: "info" },
        );
      }
      void queryClient.invalidateQueries({ queryKey: healthKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const refreshImgMut = useMutation({
    mutationFn: () => refreshImage({}),
    onSuccess: () => {
      watchedImgRefreshRef.current = true;
      toast.show("Workspace image refresh started", { variant: "info" });
      void queryClient.invalidateQueries({ queryKey: healthKey });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const rebootMut = useMutation({
    mutationFn: () => rebootHost({}),
    onSuccess: () => {
      setConfirmReboot(false);
      toast.show("Devbox is rebooting. Paseo will reconnect shortly.", { variant: "info" });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const memPct = data ? clampPct(data.host.memUsedMb, data.host.memTotalMb) : 0;
  const memTone = (() => {
    if (!data) return c.accent;
    const floor = data.host.memMinFreeMb;
    if ((floor !== undefined && data.host.memAvailMb < floor) || memPct >= 92) return c.statusDanger;
    if ((floor !== undefined && data.host.memAvailMb < floor + 1024) || memPct >= 85) return c.statusWarning;
    return c.accent;
  })();
  const updatedRel = formatRelativeIso(data?.collectedAt);
  const imageBuiltRel = formatRelativeIso(data?.imageBuiltAt);
  const hasBrokers = data?.sockets && (data.sockets.gitBroker !== null || data.sockets.vibeKeyring !== null);
  const isBatchRebuilding = rebuildAll?.status === "running";
  const isRebuildingBots = isBatchRebuilding && rebuildAll?.scope === "bots";
  const isRebuildingAll = isBatchRebuilding && rebuildAll?.scope !== "bots";
  const isPurging = purgeState?.status === "running";
  const confirmIsBots = confirmAction?.scope === "bots";
  const confirmIsRebuild = confirmAction?.mode === "rebuild";
  const confirmLabels = !confirmAction
    ? []
    : confirmIsBots
      ? (confirmIsRebuild ? (data?.botLabels ?? []) : (data?.outdatedBotLabels ?? []))
      : (confirmIsRebuild ? (data?.activeLabels ?? []) : (data?.outdatedLabels ?? []));
  const confirmCount = confirmLabels.length;

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: pad, gap: 16 }}
    >
      <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", justifyContent: "space-between", gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "700" }}>System health</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            Host resources, background services, and active microVM usage.
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {updatedRel ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>Updated {updatedRel}</Text>
          ) : null}
          <PillButton
            c={c}
            icon="RefreshCw"
            label={healthQuery.isFetching ? "Refreshing…" : "Refresh"}
            variant="surface"
            size="sm"
            disabled={healthQuery.isFetching}
            onPress={() => void healthQuery.refetch()}
          />
          <PillButton
            c={c}
            icon="Power"
            label="Reboot"
            variant="outline"
            size="sm"
            iconTint={c.statusDanger}
            disabled={rebootMut.isPending}
            onPress={() => setConfirmReboot(true)}
          />
        </View>
      </View>

      {healthQuery.isLoading ? (
        <TabStateCard c={c} message="Collecting host diagnostics…" />
      ) : !data ? (
        <TabStateCard
          c={c}
          tone="danger"
          message={`Could not load health status: ${errMsg(healthQuery.error)}`}
          action={<PillButton c={c} label="Retry" variant="surface" onPress={() => void healthQuery.refetch()} />}
        />
      ) : (
        <>
          {healthQuery.isError ? (
            <View style={[cardStyle(c, c.statusDanger), { flexDirection: "row", alignItems: "center", gap: 10 }]}>
              <Icon name="AlertTriangle" size={16} color={c.statusDanger} />
              <Text style={{ color: c.statusDanger, fontSize: 12, flex: 1 }}>
                Refresh failed (showing last snapshot): {errMsg(healthQuery.error)}
              </Text>
            </View>
          ) : null}

          {data.reboot.required ? (
            <View style={[cardStyle(c, c.statusWarning), { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }]}>
              <Icon name="AlertTriangle" size={16} color={c.statusWarning} />
              <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }}>
                System reboot pending{data.reboot.daysPending !== undefined ? (data.reboot.daysPending > 0 ? ` (${data.reboot.daysPending}d)` : " (< 1d)") : ""} for kernel or security updates.
              </Text>
              <PillButton
                c={c}
                icon="Power"
                label="Reboot now"
                variant="danger"
                size="xs"
                disabled={rebootMut.isPending}
                onPress={() => setConfirmReboot(true)}
              />
            </View>
          ) : null}

          {(data.secretViolations24h ?? 0) > 0 ? (
            <View style={[cardStyle(c, c.statusDanger), { flexDirection: "row", alignItems: "center", gap: 10 }]}>
              <Icon name="ShieldAlert" size={16} color={c.statusDanger} />
              <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }}>
                {data.secretViolations24h} secret violation{data.secretViolations24h === 1 ? "" : "s"} blocked in the last 24h.
              </Text>
            </View>
          ) : null}

          {data.diagError ? (
            <View style={[cardStyle(c, c.statusDanger), { flexDirection: "row", alignItems: "center", gap: 10 }]}>
              <Icon name="AlertTriangle" size={16} color={c.statusDanger} />
              <Text style={{ color: c.statusDanger, fontSize: 12, flex: 1 }}>
                Sandbox diagnostics unavailable: {data.diagError}
              </Text>
            </View>
          ) : null}

          {/* Host resources */}
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
              <MetricCard
                c={c}
                icon="Server"
                title="Memory"
                value={`${formatMb(data.host.memUsedMb)} / ${formatMb(data.host.memTotalMb)}`}
                subtitle={`${formatMb(data.host.memAvailMb)} available${data.host.memMinFreeMb ? ` · ${formatMb(data.host.memMinFreeMb)} floor` : ""}`}
                pct={memPct}
                barColor={memTone}
              />
              <MetricCard
                c={c}
                icon="Cpu"
                title="CPU & Uptime"
                value={`Load ${data.host.load1.toFixed(2)} / ${data.host.load5.toFixed(2)}`}
                subtitle={`${data.host.cpus} vCPUs · up ${formatUptime(data.host.uptimeSec)}`}
              />
            </View>
            {(data.host.osDisk || data.msbDisk) ? (
              <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
                {data.host.osDisk ? (
                  <MetricCard
                    c={c}
                    icon="HardDrive"
                    title="OS Disk (/)"
                    value={`${formatMb(data.host.osDisk.usedMb)} / ${formatMb(data.host.osDisk.totalMb)}`}
                    subtitle={`${formatMb(data.host.osDisk.availMb)} free`}
                    pct={clampPct(data.host.osDisk.usedMb, data.host.osDisk.totalMb)}
                    barColor={diskTone(c, data.host.osDisk)}
                  />
                ) : null}
                {data.msbDisk ? (
                  <MetricCard
                    c={c}
                    icon="HardDrive"
                    title="Microsandbox Disk (XFS)"
                    value={`${formatMb(data.msbDisk.usedMb)} / ${formatMb(data.msbDisk.totalMb)}`}
                    subtitle={`${formatMb(data.msbDisk.availMb)} free${data.msbDisk.minFreeGb ? ` · ${data.msbDisk.minFreeGb} GB floor` : ""}`}
                    pct={clampPct(data.msbDisk.usedMb, data.msbDisk.totalMb)}
                    barColor={diskTone(c, data.msbDisk)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>

          {/* Workspaces summary & Top 3 */}
          {data.workspaces ? (
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Workspaces</Text>
                  <TagPill c={c} label={`${data.workspaces.running} running`} color={data.workspaces.running > 0 ? c.statusSuccess : c.foregroundMuted} />
                  <TagPill c={c} label={`${data.workspaces.stopped} stopped`} />
                  {data.workspaces.outdated > 0 ? (
                    <TagPill c={c} label={`${data.workspaces.outdated} outdated`} color={c.statusWarning} />
                  ) : null}
                  <TagPill c={c} label={`${data.workspaces.archived} archived`} />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  {data.botLabels.length > 0 || isRebuildingBots ? (
                    <SplitActionButton
                      c={c}
                      icon="Bot"
                      iconTint={data.outdatedBotLabels.length > 0 || isRebuildingBots ? c.statusWarning : c.foregroundMuted}
                      label={
                        isRebuildingBots
                          ? `${rebuildAll?.mode === "rebuild" ? "Rebuilding" : "Updating"} bots ${rebuildAll?.completed ?? 0}/${rebuildAll?.total ?? 0}…`
                          : data.outdatedBotLabels.length > 0
                            ? `Update bots (${data.outdatedBotLabels.length})`
                            : "Update bots"
                      }
                      primaryDisabled={data.outdatedBotLabels.length === 0 || isBatchRebuilding || isPurging || rebuildAllMut.isPending}
                      menuDisabled={data.botLabels.length === 0 || isBatchRebuilding || isPurging || rebuildAllMut.isPending}
                      onPress={() => setConfirmAction({ scope: "bots", mode: "update" })}
                      menuItem={{
                        icon: "RefreshCw",
                        label: `Rebuild bots (${data.botLabels.length})`,
                        hint: "All active bots, latest image",
                        onPress: () => setConfirmAction({ scope: "bots", mode: "rebuild" }),
                      }}
                    />
                  ) : null}
                  {data.activeLabels.length > 0 || isRebuildingAll ? (
                    <SplitActionButton
                      c={c}
                      icon="RefreshCw"
                      iconTint={data.outdatedLabels.length > 0 || isRebuildingAll ? c.statusWarning : c.foregroundMuted}
                      label={
                        isRebuildingAll
                          ? `${rebuildAll?.mode === "rebuild" ? "Rebuilding" : "Updating"} ${rebuildAll?.completed ?? 0}/${rebuildAll?.total ?? 0}…`
                          : data.outdatedLabels.length > 0
                            ? `Update all (${data.outdatedLabels.length})`
                            : "Update all"
                      }
                      primaryDisabled={data.outdatedLabels.length === 0 || isBatchRebuilding || isPurging || rebuildAllMut.isPending}
                      menuDisabled={data.activeLabels.length === 0 || isBatchRebuilding || isPurging || rebuildAllMut.isPending}
                      onPress={() => setConfirmAction({ scope: "all", mode: "update" })}
                      menuItem={{
                        icon: "RefreshCw",
                        label: `Rebuild all (${data.activeLabels.length})`,
                        hint: "All active workspaces, latest image",
                        onPress: () => setConfirmAction({ scope: "all", mode: "rebuild" }),
                      }}
                    />
                  ) : null}
                  {data.workspaces.archived > 0 || isPurging ? (
                    <PillButton
                      c={c}
                      icon="Trash2"
                      label={isPurging || purgeMut.isPending ? "Purging…" : "Purge archives"}
                      variant="outline"
                      size="xs"
                      iconTint={c.statusDanger}
                      disabled={isPurging || purgeMut.isPending || isBatchRebuilding}
                      onPress={() => setConfirmPurge(true)}
                    />
                  ) : null}
                </View>
              </View>

              {rebuildAll && rebuildAll.status === "running" ? (
                <View style={[cardStyle(c, c.statusWarning), { flexDirection: "row", alignItems: "center", gap: 8 }]}>
                  <Icon name="RefreshCw" size={14} color={c.statusWarning} />
                  <Text style={{ color: c.foreground, fontSize: 12, flex: 1 }}>
                    {rebuildAll.mode === "rebuild" ? "Rebuilding" : "Updating outdated"} {rebuildAll.scope === "bots" ? "bots" : "workspaces"} ({rebuildAll.completed}/{rebuildAll.total}){(rebuildAll.currentLabel || rebuildAll.current) ? ` · ${rebuildAll.currentLabel || rebuildAll.current}` : ""}…
                  </Text>
                </View>
              ) : rebuildAll && rebuildAll.status === "failed" && rebuildAll.failed.length > 0 && dismissedRebuildAt !== (rebuildAll.finishedAt ?? rebuildAll.startedAt ?? "failed") ? (
                <View style={[cardStyle(c, c.statusDanger), { gap: 6 }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ color: c.statusDanger, fontSize: 12, fontWeight: "600", flex: 1 }}>
                      Last {rebuildAll.scope === "bots" ? "bot" : "batch"} {rebuildAll.mode === "rebuild" ? "rebuild" : "update"}: {rebuildAll.completed - rebuildAll.failed.length}/{rebuildAll.total} succeeded, {rebuildAll.failed.length} failed
                    </Text>
                    <PillButton
                      c={c}
                      icon="X"
                      variant="outline"
                      size="xs"
                      accessibilityLabel="Dismiss rebuild error"
                      onPress={() => setDismissedRebuildAt(rebuildAll.finishedAt ?? rebuildAll.startedAt ?? "failed")}
                    />
                  </View>
                  {rebuildAll.failed.slice(0, 3).map((f) => (
                    <Text key={f.instance} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                      {f.label}: {f.error}
                    </Text>
                  ))}
                </View>
              ) : null}

              <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
                <View style={[cardStyle(c), { flex: 1, minWidth: 0, gap: 10 }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
                      {showAllRam && data.topRam.length > 3 ? `Running RAM (${data.topRam.length})` : "Top RAM (running)"}
                    </Text>
                    {data.topRam.length > 3 ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          const next = !showAllRam;
                          setShowAllRam(next);
                          if (!compact) setShowAllDisk(next);
                        }}
                        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                      >
                        <Text style={{ color: c.accent, fontSize: 12, fontWeight: "500" }}>
                          {showAllRam ? "Show top 3" : `Show all (${data.topRam.length})`}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {data.topRam.length === 0 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No running microVMs.</Text>
                  ) : (
                    (showAllRam ? data.topRam : data.topRam.slice(0, 3)).map((w) => {
                      const isStopping = sleepingInst === w.instance;
                      return (
                        <View key={w.instance} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text style={{ color: c.foreground, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>{w.label}</Text>
                            <TagPill c={c} label={w.mode} />
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
                            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                              {w.residentMb !== undefined ? `${formatMb(w.residentMb)} / ${formatMb(w.limitMb)}` : `${formatMb(w.limitMb)} limit`}
                            </Text>
                            {w.mode !== "bot" ? (
                              <PillButton
                                c={c}
                                icon="Moon"
                                label={isStopping ? "…" : "Sleep"}
                                variant="outline"
                                size="xs"
                                disabled={sleepingInst !== null || isBatchRebuilding}
                                accessibilityLabel={`Put ${w.label} to sleep`}
                                onPress={() => sleepMut.mutate(w.instance)}
                              />
                            ) : null}
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>

                <View style={[cardStyle(c), { flex: 1, minWidth: 0, gap: 10 }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
                      {showAllDisk && data.topDisk.length > 3 ? `Active Disk (${data.topDisk.length})` : "Top Disk (active)"}
                    </Text>
                    {data.topDisk.length > 3 ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          const next = !showAllDisk;
                          setShowAllDisk(next);
                          if (!compact) setShowAllRam(next);
                        }}
                        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                      >
                        <Text style={{ color: c.accent, fontSize: 12, fontWeight: "500" }}>
                          {showAllDisk ? "Show top 3" : `Show all (${data.topDisk.length})`}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {data.topDisk.length === 0 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No active workspaces.</Text>
                  ) : (
                    (showAllDisk ? data.topDisk : data.topDisk.slice(0, 3)).map((w) => (
                      <View key={w.instance} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text style={{ color: c.foreground, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>{w.label}</Text>
                            <TagPill c={c} label={w.mode} />
                          </View>
                          {w.worktreeMb > 0 ? (
                            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                              sandbox {formatMb(w.sandboxMb)} · worktree {formatMb(w.worktreeMb)}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", flexShrink: 0 }}>
                          {formatMb(w.totalMb)}
                        </Text>
                      </View>
                    ))
                  )}
                </View>
              </View>
            </View>
          ) : null}

          {/* Services & background jobs */}
          <View style={{ gap: 8 }}>
            <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Services</Text>
            <View style={{ gap: 8 }}>
              {data.services.map((s) => {
                const badge = serviceBadge(c, s);
                const rel = formatRelativeIso(s.lastRunIso);
                const isImgRefresh = s.name === "devbox-image-refresh.service";
                const imgRunning = isImgRefresh && (s.state === "activating" || s.state === "active");
                return (
                  <View key={s.name} style={rowCardStyle(c, compact)}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{s.label}</Text>
                      {s.isOneshot ? (
                        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                          {isImgRefresh && imageBuiltRel
                            ? `Image built ${imageBuiltRel}${rel ? ` · Last run ${rel}` : ""}`
                            : rel
                              ? `Last run ${rel}`
                              : "No completed run recorded"}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {isImgRefresh ? (
                        <PillButton
                          c={c}
                          icon="Download"
                          label={imgRunning ? "Refreshing…" : "Refresh image"}
                          variant="surface"
                          size="xs"
                          disabled={imgRunning || s.state === "unknown" || isBatchRebuilding || refreshImgMut.isPending}
                          onPress={() => refreshImgMut.mutate()}
                        />
                      ) : null}
                      <TagPill c={c} label={badge.label} color={badge.color} />
                    </View>
                  </View>
                );
              })}
              {hasBrokers && data.sockets ? (
                <View style={rowCardStyle(c, compact)}>
                  <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>Internal brokers</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {data.sockets.gitBroker !== null ? (
                      <TagPill
                        c={c}
                        label={`Git broker: ${data.sockets.gitBroker ? "OK" : "Down"}`}
                        color={data.sockets.gitBroker ? c.statusSuccess : c.statusDanger}
                      />
                    ) : null}
                    {data.sockets.vibeKeyring !== null ? (
                      <TagPill
                        c={c}
                        label={`Vibe keyring: ${data.sockets.vibeKeyring ? "OK" : "Down"}`}
                        color={data.sockets.vibeKeyring ? c.statusSuccess : c.statusDanger}
                      />
                    ) : null}
                  </View>
                </View>
              ) : null}
            </View>
          </View>
        </>
      )}

      <Modal
        title={`${confirmIsRebuild ? "Rebuild" : "Update"} ${confirmCount} ${confirmIsRebuild ? "active" : "outdated"} ${confirmIsBots ? (confirmCount === 1 ? "bot" : "bots") : (confirmCount === 1 ? "workspace" : "workspaces")}`}
        open={confirmAction !== null}
        onOpenChange={(next) => { if (!rebuildAllMut.isPending && !next) setConfirmAction(null); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              {confirmIsBots
                ? "Files and packages outside /workspace will be lost.\nYour /workspace files and sessions are kept."
                : "Files, apps, and Docker outside /workspace will be lost.\nYour /workspace files and agent sessions are kept."}
            </Text>
            {confirmLabels.length > 0 ? (
              <View style={[cardStyle(c), { gap: 4 }]}>
                {confirmLabels.slice(0, 8).map((lbl, idx) => (
                  <Text key={`${lbl}-${idx}`} style={{ color: c.foreground, fontSize: 12 }} numberOfLines={1}>
                    • {lbl}
                  </Text>
                ))}
                {confirmLabels.length > 8 ? (
                  <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
                    +{confirmLabels.length - 8} more
                  </Text>
                ) : null}
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={rebuildAllMut.isPending} onPress={() => setConfirmAction(null)} />
              <PillButton
                c={c}
                label={
                  rebuildAllMut.isPending
                    ? "Starting…"
                    : confirmIsBots
                      ? (confirmIsRebuild ? "Rebuild bots" : "Update bots")
                      : (confirmIsRebuild ? "Rebuild all" : "Update all")
                }
                variant="primary"
                size="md"
                flex
                disabled={rebuildAllMut.isPending || isBatchRebuilding || isPurging || confirmCount === 0}
                onPress={() => { if (confirmAction) rebuildAllMut.mutate(confirmAction); }}
              />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title="Purge archived workspaces"
        open={confirmPurge}
        onOpenChange={(next) => { if (!purgeMut.isPending && !next) setConfirmPurge(false); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              {`Permanently deletes ${data?.workspaces?.archived ?? 0} archived workspace${(data?.workspaces?.archived ?? 0) === 1 ? "" : "s"} and unused image cache.`}
            </Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={purgeMut.isPending} onPress={() => setConfirmPurge(false)} />
              <PillButton c={c} label={purgeMut.isPending ? "Purging…" : "Purge archives"} variant="danger" size="md" flex disabled={purgeMut.isPending || isPurging || isBatchRebuilding || (data?.workspaces?.archived ?? 0) === 0} onPress={() => purgeMut.mutate()} />
            </View>
          </View>
        </Modal.Content>
      </Modal>

      <Modal
        title="Reboot Devbox host"
        open={confirmReboot}
        onOpenChange={(next) => { if (!rebootMut.isPending && !next) setConfirmReboot(false); }}
      >
        <Modal.Content>
          <View style={{ gap: 14 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
              {"Stops all running microVMs and restarts the VM.\nPaseo will disconnect for ~30–60 seconds while the host reboots."}
            </Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <PillButton c={c} label="Cancel" variant="secondary" size="md" flex disabled={rebootMut.isPending} onPress={() => setConfirmReboot(false)} />
              <PillButton c={c} label={rebootMut.isPending ? "Rebooting…" : "Reboot devbox"} variant="danger" size="md" flex disabled={rebootMut.isPending} onPress={() => rebootMut.mutate()} />
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </ScrollView>
  );
}
