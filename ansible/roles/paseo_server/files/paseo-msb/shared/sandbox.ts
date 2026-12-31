import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const internetPolicySchema = z.enum(["allow", "inference", "deny"]);
export type InternetPolicy = z.infer<typeof internetPolicySchema>;

export const sandboxRebuildStateSchema = z.object({
  status: z.enum(["running", "succeeded", "failed"]),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
});

export type SandboxRebuildState = z.infer<typeof sandboxRebuildStateSchema>;

export const sandboxStatusSchema = z.object({
  instance: z.string(),
  mode: z.enum(["worker", "full", "bot"]),
  state: z.string(),
  memoryMb: z.number().int().positive().optional(),
  lanAllow: z.array(z.string()),
  secrets: z.array(z.string()),
  internet: internetPolicySchema,
  hasForge: z.boolean(),
  forgeAccess: z.boolean(),
  keepAlive: z.boolean(),
  imageKey: z.string().optional(),
  imageDigest: z.string().optional(),
  imageBuilt: z.string().optional(),
  specHash: z.string().optional(),
  rebuiltAt: z.string().optional(),
  createdAt: z.string(),
  recipeOutdated: z.boolean(),
  configOutdated: z.boolean(),
  nightlyOutdated: z.boolean(),
  latestImageDigest: z.string().optional(),
  latestImageBuilt: z.string().optional(),
  rebuild: sandboxRebuildStateSchema.optional(),
});

export type SandboxStatus = z.infer<typeof sandboxStatusSchema>;

export const getSandboxStatusRpc = defineRpc({
  name: "devbox.sandbox.status",
  input: z.object({
    workspaceId: z.string().min(1),
    fresh: z.boolean().optional(),
  }),
  output: z.object({ sandbox: sandboxStatusSchema.nullable() }),
});

export const rebuildSandboxRpc = defineRpc({
  name: "devbox.sandbox.rebuild",
  input: z.object({
    workspaceId: z.string().min(1),
    memoryGb: z.number().int().positive().optional(),
    lanAllow: z.array(z.string()).optional(),
    secrets: z.array(z.string()).optional(),
    internet: internetPolicySchema.optional(),
    forgeAccess: z.boolean().optional(),
  }),
  output: z.object({ sandbox: sandboxStatusSchema }),
});

export const setSandboxPowerRpc = defineRpc({
  name: "devbox.sandbox.power",
  input: z.object({
    workspaceId: z.string().min(1),
    action: z.enum(["sleep", "wake"]),
  }),
  output: z.object({ sandbox: sandboxStatusSchema }),
});

export const setSandboxKeepAliveRpc = defineRpc({
  name: "devbox.sandbox.keep_alive",
  input: z.object({
    workspaceId: z.string().min(1),
    keepAlive: z.boolean(),
  }),
  output: z.object({
    sandbox: sandboxStatusSchema,
    wakeError: z.string().optional(),
  }),
});
