import { execFile } from "node:child_process";
import { readFileSync, statfsSync, statSync } from "node:fs";
import { cpus as osCpus, loadavg, uptime as osUptime } from "node:os";
import { promisify } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  getHealthRpc,
  helperDiagSchema,
  purgeArchivesRpc,
  rebootHostRpc,
  rebuildOutdatedRpc,
  refreshImageRpc,
  sleepWorkspaceRpc,
  type DiskUsage,
  type HealthSnapshot,
  type PurgeArchivesState,
  type RebuildAllState,
  type ServiceHealth,
} from "../shared/health";

const execFileAsync = promisify(execFile);
const HOST_CTL_BIN = "/usr/local/sbin/devbox-host-ctl";

const purgeResultSchema = z.object({
  purgedArchives: z.number().int().nonnegative().default(0),
  failedArchives: z.number().int().nonnegative().default(0),
  staleRelaySessions: z.number().int().nonnegative().default(0),
});

export interface HealthOptions {
  enabledAgents: readonly string[];
  gatewayEnabled: boolean;
  ollamaEnabled: boolean;
  runHelper: (args: string[], timeoutMs?: number) => Promise<string>;
  getSandboxMode: (instance: string) => string | undefined;
  isInstanceRebuilding: (instance: string) => boolean;
  runInstanceRebuild: (instance: string) => Promise<void>;
  onInstanceStopped: (instance: string) => void;
  onSandboxesChanged: () => Promise<void>;
  isDisposed: () => boolean;
}

function readHostStats(): HealthSnapshot["host"] {
  let memTotalMb = 0;
  let memAvailMb = 0;
  try {
    const raw = readFileSync("/proc/meminfo", "utf8");
    const kb = (key: string) => {
      const m = raw.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m"));
      return m ? Number(m[1]) : 0;
    };
    memTotalMb = Math.round(kb("MemTotal") / 1024);
    memAvailMb = Math.round(kb("MemAvailable") / 1024);
  } catch {}

  let osDisk: DiskUsage | null = null;
  try {
    const s = statfsSync("/");
    const totalMb = Math.round((s.blocks * s.bsize) / 1048576);
    const availMb = Math.round((s.bavail * s.bsize) / 1048576);
    const usedMb = Math.max(0, Math.round(((s.blocks - s.bfree) * s.bsize) / 1048576));
    osDisk = { totalMb, usedMb, availMb };
  } catch {}

  const [load1 = 0, load5 = 0] = loadavg();
  return {
    memTotalMb,
    memUsedMb: Math.max(0, memTotalMb - memAvailMb),
    memAvailMb,
    load1: Math.round(load1 * 100) / 100,
    load5: Math.round(load5 * 100) / 100,
    cpus: Math.max(1, osCpus().length),
    uptimeSec: Math.max(0, Math.floor(osUptime())),
    osDisk,
  };
}

function readRebootStatus(): HealthSnapshot["reboot"] {
  try {
    const st = statSync("/var/run/reboot-required");
    const daysPending = Math.max(0, Math.floor((Date.now() - st.mtimeMs) / 86_400_000));
    return { required: true, sinceIso: new Date(st.mtimeMs).toISOString(), daysPending };
  } catch {
    return { required: false };
  }
}

async function readServices(opts: HealthOptions): Promise<ServiceHealth[]> {
  const defs: Array<{ unit: string; label: string; isOneshot?: boolean }> = [
    { unit: "paseo-server.service", label: "Paseo server" },
    ...(opts.gatewayEnabled ? [{ unit: "inference-gateway.service", label: "Inference gateway" }] : []),
    ...(opts.ollamaEnabled ? [{ unit: "ollama.service", label: "Ollama" }] : []),
    { unit: "devbox-image-refresh.service", label: "Nightly image refresh", isOneshot: true },
    ...(opts.enabledAgents.includes("mistral-vibe")
      ? [{ unit: "devbox-vibe-refresh.service", label: "Vibe token refresh", isOneshot: true }]
      : []),
  ];

  const byUnit = new Map<string, Record<string, string>>();
  try {
    const { stdout } = await execFileAsync(
      "systemctl",
      [
        "show",
        ...defs.map((d) => d.unit),
        "-p",
        "Id,LoadState,ActiveState,Result,ExecMainExitTimestamp",
        "--no-pager",
      ],
      { timeout: 5_000, env: { ...process.env, TZ: "UTC", LC_ALL: "C" } },
    );
    for (const block of stdout.trim().split(/\n\s*\n/)) {
      const props: Record<string, string> = {};
      for (const line of block.split("\n")) {
        const eq = line.indexOf("=");
        if (eq > 0) props[line.slice(0, eq)] = line.slice(eq + 1).trim();
      }
      if (props.Id) byUnit.set(props.Id, props);
    }
  } catch {}

  return defs.map((d) => {
    const p = byUnit.get(d.unit);
    const loaded = p && p.LoadState !== "not-found" && p.LoadState !== "masked";
    const rawState = loaded ? p.ActiveState : undefined;
    const state: ServiceHealth["state"] =
      rawState === "active" || rawState === "inactive" || rawState === "failed" || rawState === "activating"
        ? rawState
        : rawState === "reloading" || rawState === "deactivating"
          ? "activating"
          : "unknown";
    const tsRaw = loaded ? p.ExecMainExitTimestamp : undefined;
    const tsMs = tsRaw && tsRaw !== "n/a" ? Date.parse(tsRaw) : Number.NaN;
    return {
      name: d.unit,
      label: d.label,
      state,
      ...(loaded && p.Result ? { result: p.Result } : {}),
      ...(Number.isFinite(tsMs) ? { lastRunIso: new Date(tsMs).toISOString() } : {}),
      ...(d.isOneshot ? { isOneshot: true } : {}),
    };
  });
}

type RawWorkspace = {
  name?: unknown;
  title?: unknown;
  cwd?: unknown;
  directory?: unknown;
  workspaceDirectory?: unknown;
  path?: unknown;
  metadata?: Record<string, unknown>;
};

async function fetchWorkspaceList(paseo: { workspaces: { list: () => Promise<unknown> } }): Promise<RawWorkspace[]> {
  try {
    const raw = await paseo.workspaces.list();
    const obj = raw as { workspaces?: unknown[]; entries?: unknown[] } | null;
    const list = Array.isArray(raw) ? raw : Array.isArray(obj?.workspaces) ? obj.workspaces : Array.isArray(obj?.entries) ? obj.entries : [];
    return list.filter((x): x is RawWorkspace => Boolean(x && typeof x === "object"));
  } catch {
    return [];
  }
}

function buildWorkspaceNameMap(workspaces: RawWorkspace[], instances: Set<string>): Map<string, string> {
  const names = new Map<string, string>();
  if (instances.size === 0) return names;
  for (const ws of workspaces) {
    const wsName = typeof ws.name === "string" && ws.name.trim()
      ? ws.name.trim()
      : typeof ws.title === "string" && ws.title.trim()
        ? ws.title.trim()
        : "";
    if (!wsName) continue;
    const msb = ws.metadata?.["paseo-msb"] as { instance?: unknown } | undefined;
    if (typeof msb?.instance === "string" && instances.has(msb.instance)) {
      names.set(msb.instance, wsName);
      continue;
    }
    const dir = [ws.workspaceDirectory, ws.directory, ws.cwd, ws.path]
      .find((v): v is string => typeof v === "string" && v.length > 0) ?? "";
    if (!dir) continue;
    const segs = dir.split("/");
    const tail = segs.slice(-2);
    for (const inst of instances) {
      if (!names.has(inst) && tail.includes(inst)) names.set(inst, wsName);
    }
  }
  return names;
}

async function runHostCtl(action: "refresh-image" | "reboot"): Promise<void> {
  try {
    await execFileAsync("sudo", ["-n", HOST_CTL_BIN, action], { timeout: 10_000, maxBuffer: 64 * 1024 });
  } catch (err) {
    const stderr = typeof (err as { stderr?: unknown })?.stderr === "string" ? (err as { stderr: string }).stderr : "";
    const lines = stderr.trim().split("\n").map((l) => l.trim()).filter(Boolean);
    throw new Error(lines[lines.length - 1] || (err instanceof Error ? err.message : String(err)));
  }
}

function parseDiagJson(raw: string) {
  try {
    return helperDiagSchema.safeParse(JSON.parse(raw));
  } catch {
    return { success: false as const };
  }
}

export function registerHealth(server: PluginServerContext, opts: HealthOptions): () => void {
  let rebuildAll: RebuildAllState = { status: "idle", total: 0, completed: 0, failed: [] };
  let rebuildAllLaunching = false;
  let purgeArchivesState: PurgeArchivesState = { status: "idle", purgedArchives: 0, failedArchives: 0, staleRelaySessions: 0 };

  const disposers = [
    server.handle(getHealthRpc, async (_input, ctx) => {
      const host = readHostStats();
      const reboot = readRebootStatus();
      const [services, workspaces, diagRes] = await Promise.all([
        readServices(opts),
        fetchWorkspaceList(ctx.paseo),
        opts.runHelper(["diag"], 15_000)
          .then((out) => {
            const parsed = parseDiagJson(out);
            return parsed.success
              ? { ok: true as const, data: parsed.data }
              : { ok: false as const, error: "Invalid diagnostics payload from devbox-workspace." };
          })
          .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) })),
      ]);

      if (!diagRes.ok) {
        return {
          collectedAt: new Date().toISOString(),
          imageBuiltAt: null,
          host,
          reboot,
          services,
          msbDisk: null,
          workspaces: null,
          activeLabels: [],
          botLabels: [],
          outdatedLabels: [],
          outdatedBotLabels: [],
          topRam: [],
          topDisk: [],
          secretViolations24h: null,
          sockets: null,
          rebuildAll,
          purgeArchives: purgeArchivesState,
          diagError: diagRes.error,
        };
      }

      const d = diagRes.data;
      if (typeof d.minFreeMemMb === "number") host.memMinFreeMb = d.minFreeMemMb;
      const activeIds = d.activeInstances ?? [];
      const botIds = d.botInstances ?? [];
      const outdatedIds = d.outdatedInstances ?? [];
      const outdatedBotIds = d.outdatedBotInstances ?? [];
      const diagLabels = d.instanceLabels ?? {};
      const instances = new Set<string>([
        ...activeIds,
        ...botIds,
        ...outdatedIds,
        ...outdatedBotIds,
        ...(d.topRam ?? []).map((w) => w.instance),
        ...(d.topDisk ?? []).map((w) => w.instance),
      ]);
      const wsNames = buildWorkspaceNameMap(workspaces, instances);
      const labelFor = (instance: string, fallback: string) => wsNames.get(instance) ?? fallback;
      const labelForId = (id: string) => labelFor(id, Object.hasOwn(diagLabels, id) ? diagLabels[id] : id);

      return {
        collectedAt: new Date().toISOString(),
        imageBuiltAt: d.imageBuiltAt ?? null,
        host,
        reboot,
        services,
        msbDisk: d.msbDisk ?? null,
        workspaces: d.workspaces ?? null,
        activeLabels: activeIds.map(labelForId),
        botLabels: botIds.map(labelForId),
        outdatedLabels: outdatedIds.map(labelForId),
        outdatedBotLabels: outdatedBotIds.map(labelForId),
        topRam: (d.topRam ?? []).map((w) => ({ ...w, label: labelFor(w.instance, w.label) })),
        topDisk: (d.topDisk ?? []).map((w) => ({ ...w, label: labelFor(w.instance, w.label) })),
        secretViolations24h: d.secretViolations24h ?? null,
        sockets: d.sockets ?? null,
        rebuildAll,
        purgeArchives: purgeArchivesState,
      };
    }),

    server.handle(sleepWorkspaceRpc, async ({ instance }) => {
      if (opts.getSandboxMode(instance) === "bot") {
        throw new Error("Bot workspaces cannot be put to sleep from Health.");
      }
      if (opts.isInstanceRebuilding(instance)) {
        throw new Error("Workspace is currently rebuilding.");
      }
      await opts.runHelper(["stop", instance], 25_000);
      opts.onInstanceStopped(instance);
      await opts.onSandboxesChanged();
      return { ok: true as const };
    }),

    server.handle(purgeArchivesRpc, async () => {
      if (rebuildAll.status === "running" || rebuildAllLaunching) {
        throw new Error("Cannot purge archives while workspaces are rebuilding.");
      }
      if (purgeArchivesState.status === "running") return purgeArchivesState;
      const startedAt = new Date().toISOString();
      purgeArchivesState = { status: "running", purgedArchives: 0, failedArchives: 0, staleRelaySessions: 0, startedAt };

      void (async () => {
        try {
          const out = await opts.runHelper(["purge-archives"], 180_000);
          if (opts.isDisposed()) return;
          const parsed = purgeResultSchema.safeParse(JSON.parse(out.trim()));
          if (!parsed.success) throw new Error("Unexpected response format from devbox-workspace purge-archives.");
          await opts.onSandboxesChanged().catch(() => {});
          purgeArchivesState = {
            status: parsed.data.failedArchives > 0 ? "failed" : "succeeded",
            ...parsed.data,
            startedAt,
            finishedAt: new Date().toISOString(),
            ...(parsed.data.failedArchives > 0
              ? {
                  error:
                    parsed.data.purgedArchives > 0
                      ? `Purged ${parsed.data.purgedArchives} archive(s), ${parsed.data.failedArchives} failed.`
                      : `${parsed.data.failedArchives} archive(s) failed to purge.`,
                }
              : {}),
          };
        } catch (err) {
          if (opts.isDisposed()) return;
          await opts.onSandboxesChanged().catch(() => {});
          purgeArchivesState = {
            status: "failed",
            purgedArchives: 0,
            failedArchives: 0,
            staleRelaySessions: 0,
            startedAt,
            finishedAt: new Date().toISOString(),
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })();

      return purgeArchivesState;
    }),

    server.handle(rebuildOutdatedRpc, async (input, ctx) => {
      if (purgeArchivesState.status === "running") {
        throw new Error("Cannot rebuild workspaces while archives are being purged.");
      }
      if (rebuildAll.status === "running" || rebuildAllLaunching) return rebuildAll;
      const scope = input.scope ?? "all";
      const mode = input.mode ?? "update";
      rebuildAllLaunching = true;
      let targets: string[] = [];
      let diagLabels: Record<string, string> = {};
      let wsNames = new Map<string, string>();
      try {
        const [raw, workspaces] = await Promise.all([
          opts.runHelper(["diag"], 15_000),
          fetchWorkspaceList(ctx.paseo),
        ]);
        const parsed = parseDiagJson(raw);
        if (!parsed.success) throw new Error("Could not read workspaces from devbox-workspace diag.");
        const rawTargets = scope === "bots"
          ? (mode === "rebuild" ? (parsed.data.botInstances ?? []) : (parsed.data.outdatedBotInstances ?? []))
          : (mode === "rebuild" ? (parsed.data.activeInstances ?? []) : (parsed.data.outdatedInstances ?? []));
        targets = rawTargets.filter((inst) => !opts.isInstanceRebuilding(inst));
        diagLabels = parsed.data.instanceLabels ?? {};
        wsNames = buildWorkspaceNameMap(workspaces, new Set(targets));
      } finally {
        rebuildAllLaunching = false;
      }

      if (targets.length === 0) {
        rebuildAll = { status: "idle", scope, mode, total: 0, completed: 0, failed: [] };
        return rebuildAll;
      }

      const startedAt = new Date().toISOString();
      const labelOf = (inst: string) => wsNames.get(inst) ?? (Object.hasOwn(diagLabels, inst) ? diagLabels[inst] : inst);
      rebuildAll = {
        status: "running",
        scope,
        mode,
        total: targets.length,
        completed: 0,
        current: targets[0],
        currentLabel: labelOf(targets[0]),
        failed: [],
        startedAt,
      };

      void (async () => {
        const failed: Array<{ instance: string; label: string; error: string }> = [];
        let completed = 0;
        for (const inst of targets) {
          if (opts.isDisposed()) return;
          rebuildAll = {
            status: "running",
            scope,
            mode,
            total: targets.length,
            completed,
            current: inst,
            currentLabel: labelOf(inst),
            failed: [...failed],
            startedAt,
          };
          try {
            await opts.runInstanceRebuild(inst);
          } catch (err) {
            failed.push({ instance: inst, label: labelOf(inst), error: err instanceof Error ? err.message : String(err) });
          }
          completed += 1;
        }
        if (opts.isDisposed()) return;
        rebuildAll = {
          status: failed.length > 0 ? "failed" : "succeeded",
          scope,
          mode,
          total: targets.length,
          completed,
          failed,
          startedAt,
          finishedAt: new Date().toISOString(),
        };
      })();

      return rebuildAll;
    }),

    server.handle(refreshImageRpc, async () => {
      await runHostCtl("refresh-image");
      return { started: true as const };
    }),

    server.handle(rebootHostRpc, async () => {
      await runHostCtl("reboot");
      return { scheduled: true as const };
    }),
  ];

  return () => {
    for (const d of disposers) d();
  };
}
