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

export const helperDiagSchema = z.object({
  minFreeMemMb: z.number().int().nonnegative().optional(),
  msbDisk: diskUsageSchema.nullable().optional(),
  workspaces: workspaceCountsSchema.nullable().optional(),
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
  topRam: z.array(topRamWorkspaceSchema),
  topDisk: z.array(topDiskWorkspaceSchema),
  secretViolations24h: z.number().int().nonnegative().nullable(),
  sockets: z.object({
    gitBroker: z.boolean().nullable(),
    vibeKeyring: z.boolean().nullable(),
  }).nullable(),
  diagError: z.string().optional(),
});

export type HealthSnapshot = z.infer<typeof healthSnapshotSchema>;
export type DiskUsage = z.infer<typeof diskUsageSchema>;
export type ServiceHealth = z.infer<typeof serviceHealthSchema>;
export type TopRamWorkspace = z.infer<typeof topRamWorkspaceSchema>;
export type TopDiskWorkspace = z.infer<typeof topDiskWorkspaceSchema>;

export const getHealthRpc = defineRpc({
  name: "devbox.health.get",
  input: z.object({}),
  output: healthSnapshotSchema,
});
