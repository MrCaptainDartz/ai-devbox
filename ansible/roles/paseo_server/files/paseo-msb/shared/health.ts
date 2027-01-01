import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const diskUsageSchema = z.object({
  totalMb: z.number().int().nonnegative(),
  usedMb: z.number().int().nonnegative(),
  availMb: z.number().int().nonnegative(),
  minFreeGb: z.number().int().nonnegative().optional(),
});

export const serviceHealthSchema = z.object({
  name: z.string(),
  label: z.string(),
  state: z.enum(["active", "inactive", "failed", "activating", "unknown"]),
  result: z.string().optional(),
  lastRunIso: z.string().optional(),
  isOneshot: z.boolean().optional(),
});

export const topRamWorkspaceSchema = z.object({
  instance: z.string(),
  label: z.string(),
  mode: z.string(),
  residentMb: z.number().int().nonnegative().optional(),
  limitMb: z.number().int().positive(),
});

export const topDiskWorkspaceSchema = z.object({
  instance: z.string(),
  label: z.string(),
  mode: z.string(),
  sandboxMb: z.number().int().nonnegative(),
  worktreeMb: z.number().int().nonnegative(),
  totalMb: z.number().int().nonnegative(),
});

export const workspaceCountsSchema = z.object({
  running: z.number().int().nonnegative(),
  stopped: z.number().int().nonnegative(),
  archived: z.number().int().nonnegative(),
  outdated: z.number().int().nonnegative(),
});

export const rebuildScopeSchema = z.enum(["all", "bots"]);
export type RebuildScope = z.infer<typeof rebuildScopeSchema>;

export const rebuildModeSchema = z.enum(["update", "rebuild"]);
export type RebuildMode = z.infer<typeof rebuildModeSchema>;

export const rebuildAllStateSchema = z.object({
  status: z.enum(["idle", "running", "succeeded", "failed"]),
  scope: rebuildScopeSchema.optional(),
  mode: rebuildModeSchema.optional(),
  total: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  current: z.string().optional(),
  currentLabel: z.string().optional(),
  failed: z.array(z.object({ instance: z.string(), label: z.string(), error: z.string() })),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
});

export const purgeArchivesStateSchema = z.object({
  status: z.enum(["idle", "running", "succeeded", "failed"]),
  purgedArchives: z.number().int().nonnegative(),
  failedArchives: z.number().int().nonnegative(),
  staleRelaySessions: z.number().int().nonnegative(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
});

export const helperDiagSchema = z.object({
  minFreeMemMb: z.number().int().nonnegative().optional(),
  imageBuiltAt: z.string().nullable().optional(),
  msbDisk: diskUsageSchema.nullable().optional(),
  workspaces: workspaceCountsSchema.nullable().optional(),
  activeInstances: z.array(z.string()).optional(),
  botInstances: z.array(z.string()).optional(),
  outdatedInstances: z.array(z.string()).optional(),
  outdatedBotInstances: z.array(z.string()).optional(),
  instanceLabels: z.record(z.string(), z.string()).optional(),
  topRam: z.array(topRamWorkspaceSchema).optional(),
  topDisk: z.array(topDiskWorkspaceSchema).optional(),
  secretViolations24h: z.number().int().nonnegative().nullable().optional(),
  sockets: z.object({
    gitBroker: z.boolean().nullable(),
    vibeKeyring: z.boolean().nullable(),
  }).nullable().optional(),
});

export const healthSnapshotSchema = z.object({
  collectedAt: z.string(),
  imageBuiltAt: z.string().nullable(),
  host: z.object({
    memTotalMb: z.number().int().nonnegative(),
    memUsedMb: z.number().int().nonnegative(),
    memAvailMb: z.number().int().nonnegative(),
    memMinFreeMb: z.number().int().nonnegative().optional(),
    load1: z.number().nonnegative(),
    load5: z.number().nonnegative(),
    cpus: z.number().int().positive(),
    uptimeSec: z.number().int().nonnegative(),
    osDisk: diskUsageSchema.nullable(),
  }),
  reboot: z.object({
    required: z.boolean(),
    sinceIso: z.string().optional(),
    daysPending: z.number().int().nonnegative().optional(),
  }),
  services: z.array(serviceHealthSchema),
  msbDisk: diskUsageSchema.nullable(),
  workspaces: workspaceCountsSchema.nullable(),
  activeLabels: z.array(z.string()),
  botLabels: z.array(z.string()),
  outdatedLabels: z.array(z.string()),
  outdatedBotLabels: z.array(z.string()),
  topRam: z.array(topRamWorkspaceSchema),
  topDisk: z.array(topDiskWorkspaceSchema),
  secretViolations24h: z.number().int().nonnegative().nullable(),
  sockets: z.object({
    gitBroker: z.boolean().nullable(),
    vibeKeyring: z.boolean().nullable(),
  }).nullable(),
  rebuildAll: rebuildAllStateSchema,
  purgeArchives: purgeArchivesStateSchema,
  diagError: z.string().optional(),
});

export type HealthSnapshot = z.infer<typeof healthSnapshotSchema>;
export type DiskUsage = z.infer<typeof diskUsageSchema>;
export type ServiceHealth = z.infer<typeof serviceHealthSchema>;
export type TopRamWorkspace = z.infer<typeof topRamWorkspaceSchema>;
export type TopDiskWorkspace = z.infer<typeof topDiskWorkspaceSchema>;
export type RebuildAllState = z.infer<typeof rebuildAllStateSchema>;
export type PurgeArchivesState = z.infer<typeof purgeArchivesStateSchema>;

export const getHealthRpc = defineRpc({
  name: "devbox.health.get",
  input: z.object({}),
  output: healthSnapshotSchema,
});

export const sleepWorkspaceRpc = defineRpc({
  name: "devbox.health.sleep_workspace",
  input: z.object({ instance: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/) }),
  output: z.object({ ok: z.literal(true) }),
});

export const purgeArchivesRpc = defineRpc({
  name: "devbox.health.purge_archives",
  input: z.object({}),
  output: purgeArchivesStateSchema,
});

export const rebuildOutdatedRpc = defineRpc({
  name: "devbox.health.rebuild_outdated",
  input: z.object({
    scope: rebuildScopeSchema.optional(),
    mode: rebuildModeSchema.optional(),
  }),
  output: rebuildAllStateSchema,
});

export const refreshImageRpc = defineRpc({
  name: "devbox.health.refresh_image",
  input: z.object({}),
  output: z.object({ started: z.literal(true) }),
});

export const rebootHostRpc = defineRpc({
  name: "devbox.health.reboot_host",
  input: z.object({}),
  output: z.object({ scheduled: z.literal(true) }),
});
