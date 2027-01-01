import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import {
  getHealthRpc,
  type DiskUsage,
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

function formatRelativeIso(iso?: string): string | null {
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

export function DevboxHealthTab({ theme, host, layout }: TabProps) {
  const c = theme.colors;
  const compact = layout.compact;
  const pad = compact ? 14 : 24;
  const getHealth = useRpc(getHealthRpc);

  const healthQuery = useQuery({
    queryKey: ["devbox-health", host.id],
    queryFn: () => getHealth({}),
    staleTime: 10_000,
  });

  const data = healthQuery.data;
  const memPct = data ? clampPct(data.host.memUsedMb, data.host.memTotalMb) : 0;
  const memTone = (() => {
    if (!data) return c.accent;
    const floor = data.host.memMinFreeMb;
    if ((floor !== undefined && data.host.memAvailMb < floor) || memPct >= 92) return c.statusDanger;
    if ((floor !== undefined && data.host.memAvailMb < floor + 1024) || memPct >= 85) return c.statusWarning;
    return c.accent;
  })();
  const updatedRel = formatRelativeIso(data?.collectedAt);
  const hasBrokers = data?.sockets && (data.sockets.gitBroker !== null || data.sockets.vibeKeyring !== null);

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
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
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
            <View style={[cardStyle(c, c.statusWarning), { flexDirection: "row", alignItems: "center", gap: 10 }]}>
              <Icon name="AlertTriangle" size={16} color={c.statusWarning} />
              <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }}>
                System reboot pending{data.reboot.daysPending ? ` (${data.reboot.daysPending}d)` : " (< 1d)"} for kernel or security updates.
              </Text>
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
                <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>Workspaces</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <TagPill c={c} label={`${data.workspaces.running} running`} color={data.workspaces.running > 0 ? c.statusSuccess : c.foregroundMuted} />
                  <TagPill c={c} label={`${data.workspaces.stopped} stopped`} />
                  {data.workspaces.outdated > 0 ? (
                    <TagPill c={c} label={`${data.workspaces.outdated} outdated`} color={c.statusWarning} />
                  ) : null}
                  <TagPill c={c} label={`${data.workspaces.archived} archived`} />
                </View>
              </View>

              <View style={{ flexDirection: compact ? "column" : "row", gap: 10 }}>
                <View style={[cardStyle(c), { flex: 1, minWidth: 0, gap: 10 }]}>
                  <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>Top RAM (running)</Text>
                  {data.topRam.length === 0 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No running microVMs.</Text>
                  ) : (
                    data.topRam.map((w) => (
                      <View key={w.instance} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text style={{ color: c.foreground, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>{w.label}</Text>
                          <TagPill c={c} label={w.mode} />
                        </View>
                        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", flexShrink: 0 }}>
                          {w.residentMb !== undefined ? `${formatMb(w.residentMb)} / ${formatMb(w.limitMb)}` : `${formatMb(w.limitMb)} limit`}
                        </Text>
                      </View>
                    ))
                  )}
                </View>

                <View style={[cardStyle(c), { flex: 1, minWidth: 0, gap: 10 }]}>
                  <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>Top Disk (active)</Text>
                  {data.topDisk.length === 0 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No active workspaces.</Text>
                  ) : (
                    data.topDisk.map((w) => (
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
                return (
                  <View key={s.name} style={rowCardStyle(c, compact)}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{s.label}</Text>
                      {s.isOneshot ? (
                        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                          {rel ? `Last run ${rel}` : "No completed run recorded"}
                        </Text>
                      ) : null}
                    </View>
                    <TagPill c={c} label={badge.label} color={badge.color} />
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
    </ScrollView>
  );
}
