import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const GATEWAY_ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const GATEWAY_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/;
export const GATEWAY_PROVIDER_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const GATEWAY_API_BASE_RE = /^https?:\/\/[A-Za-z0-9._:/-]+$/;

export function normalizeOllamaCloudModel(raw: string): string {
  let s = raw.trim().replace(/^ollama(?:_chat)?\//, "").trim();
  if (!s) return "";
  if (s.endsWith(":cloud") || s.endsWith("-cloud")) return s;
  return s.includes(":") ? `${s}-cloud` : `${s}:cloud`;
}

export function validateGatewayAlias(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return "Model alias is required.";
  if (!GATEWAY_ALIAS_RE.test(s) || s.includes("..")) return "Alias must match [a-z0-9][a-z0-9._-]* (max 64 chars).";
  return null;
}

export function validateGatewayModel(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "Upstream model is required.";
  const slash = s.indexOf("/");
  if (!GATEWAY_MODEL_RE.test(s) || s.includes("..") || slash <= 0) {
    return "Model must be '<provider>/<model-id>' (e.g. openai/gpt-5.4 or litellm_proxy/my-model).";
  }
  const provider = s.slice(0, slash);
  const rest = s.slice(slash + 1);
  if (!GATEWAY_PROVIDER_RE.test(provider) || !rest || rest.startsWith("/")) return `Invalid LiteLLM provider prefix '${provider}'.`;
  return null;
}

function apiBaseOrigin(url: string): string | null {
  const m = url.match(/^(https?):\/\/([A-Za-z0-9.-]+)(?::(\d+))?(?:\/|$)/i);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const port = m[3] ? Number(m[3]) : (scheme === "https" ? 443 : 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `${scheme}://${m[2].toLowerCase()}:${port}`;
}

export function validateGatewayApiBase(raw: string, allowedBases?: readonly string[]): string | null {
  const s = raw.trim().replace(/\/+$/, "");
  if (!s) return null;
  if (s.length > 256 || !GATEWAY_API_BASE_RE.test(s) || s.includes("..")) {
    return "API base URL must be a valid https:// URL.";
  }
  const origin = apiBaseOrigin(s);
  if (!origin) return "API base URL must be a valid URL.";
  if (origin.startsWith("http://")) {
    if (Array.isArray(allowedBases) && allowedBases.some((b) => apiBaseOrigin(b) === origin)) return null;
    return "API base URL must use https:// (or select a whitelisted base).";
  }
  return null;
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_048_576;
    return Number.isInteger(m) ? `${m}M` : `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens % 1000 === 0 && tokens % 1024 !== 0) return `${tokens / 1000}k`;
  return `${Math.round(tokens / 1024)}k`;
}

export const compactionDefaultsSchema = z.object({
  baseReserve: z.number().int().nonnegative(),
  baseKeep: z.number().int().nonnegative(),
  largeReserve: z.number().int().nonnegative(),
  largeKeep: z.number().int().nonnegative(),
});

export type CompactionDefaults = z.infer<typeof compactionDefaultsSchema>;

export const DEFAULT_COMPACTION: CompactionDefaults = {
  baseReserve: 62144,
  baseKeep: 25000,
  largeReserve: 598576,
  largeKeep: 50000,
};

export function defaultCompactionForContext(ctx: number, d: CompactionDefaults = DEFAULT_COMPACTION): { reserve: number; keep: number } {
  let reserve = ctx >= 800_000 ? d.largeReserve : ctx >= 400_000 ? 262_144 : ctx > 262_144 ? 131_072 : d.baseReserve;
  let keep = ctx >= 800_000 ? d.largeKeep : ctx >= 400_000 ? 40_000 : d.baseKeep;
  if (reserve + keep >= ctx) reserve = Math.floor(ctx / 2);
  if (reserve + keep >= ctx) keep = ctx > reserve ? Math.floor((ctx - reserve) / 2) : 0;
  return { reserve, keep };
}

export const gatewayModelSchema = z.object({
  alias: z.string(),
  model: z.string(),
  name: z.string(),
  apiBase: z.string(),
  contextWindow: z.number().int().positive(),
  reasoning: z.boolean(),
  input: z.array(z.enum(["text", "image"])),
  compactionReserveTokens: z.number().int().nonnegative(),
  compactionKeepRecentTokens: z.number().int().nonnegative(),
  hasApiKey: z.boolean(),
});

export type GatewayModel = z.infer<typeof gatewayModelSchema>;

export const ollamaCatalogModelSchema = z.object({
  name: z.string(),
  cloudModel: z.string(),
});

export type OllamaCatalogModel = z.infer<typeof ollamaCatalogModelSchema>;

export const agentsOverviewSchema = z.object({
  antigravity: z.object({
    installed: z.boolean(),
    signedIn: z.boolean(),
    account: z.string(),
    mirrored: z.boolean(),
    loginPending: z.boolean(),
    error: z.string().optional(),
  }),
  mistralVibe: z.object({
    installed: z.boolean(),
    signedIn: z.boolean(),
    expired: z.boolean(),
    loginPending: z.boolean(),
    error: z.string().optional(),
  }),
  ollama: z.object({
    enabled: z.boolean(),
    signedIn: z.boolean(),
    name: z.string(),
    plan: z.string(),
    error: z.string().optional(),
  }),
  gateway: z.object({
    enabled: z.boolean(),
    models: z.array(gatewayModelSchema),
    allowedLanBases: z.array(z.string()),
    compactionDefaults: compactionDefaultsSchema,
    error: z.string().optional(),
  }),
});

export type AgentsOverview = z.infer<typeof agentsOverviewSchema>;

export const getAgentsOverviewRpc = defineRpc({
  name: "devbox.agents.status",
  input: z.object({}),
  output: agentsOverviewSchema,
});

export const startAgyLoginRpc = defineRpc({
  name: "devbox.agents.agy_login_start",
  input: z.object({}),
  output: z.object({ url: z.string() }),
});

export const completeAgyLoginRpc = defineRpc({
  name: "devbox.agents.agy_login_complete",
  input: z.object({ code: z.string().min(1).max(4096) }),
  output: z.object({ signedIn: z.boolean(), account: z.string(), mirrored: z.boolean() }),
});

export const cancelAgyLoginRpc = defineRpc({
  name: "devbox.agents.agy_login_cancel",
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
});

export const signOutAgyRpc = defineRpc({
  name: "devbox.agents.agy_signout",
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
});

export const startVibeLoginRpc = defineRpc({
  name: "devbox.agents.vibe_login_start",
  input: z.object({}),
  output: z.object({ verificationUri: z.string(), verificationUriComplete: z.string(), userCode: z.string() }),
});

export const cancelVibeLoginRpc = defineRpc({
  name: "devbox.agents.vibe_login_cancel",
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
});

export const signOutVibeRpc = defineRpc({
  name: "devbox.agents.vibe_signout",
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
});

export const startOllamaSigninRpc = defineRpc({
  name: "devbox.agents.ollama_signin",
  input: z.object({ reconnect: z.boolean().optional() }),
  output: z.object({ status: z.enum(["signed_in", "pending"]), url: z.string(), name: z.string(), plan: z.string() }),
});

export const signOutOllamaRpc = defineRpc({
  name: "devbox.agents.ollama_signout",
  input: z.object({}),
  output: z.object({ ok: z.literal(true) }),
});

export const listOllamaCatalogRpc = defineRpc({
  name: "devbox.agents.ollama_catalog",
  input: z.object({}),
  output: z.object({ models: z.array(ollamaCatalogModelSchema) }),
});

export const getOllamaModelInfoRpc = defineRpc({
  name: "devbox.agents.ollama_model_info",
  input: z.object({ model: z.string().min(1).max(160) }),
  output: z.object({
    model: z.string(),
    contextWindow: z.number().int().min(1024).max(10_000_000),
    reasoning: z.boolean(),
    vision: z.boolean(),
  }),
});

export const addGatewayModelRpc = defineRpc({
  name: "devbox.gateway.add_model",
  input: z.object({
    source: z.enum(["ollama", "external"]),
    alias: z.string().min(1).max(64),
    model: z.string().min(1).max(192),
    apiBase: z.string().max(256).optional(),
    apiKey: z.string().max(8192).optional(),
    contextWindow: z.number().int().min(1024).max(10_000_000).optional(),
    reasoning: z.boolean().optional(),
    vision: z.boolean().optional(),
    compactionReserveTokens: z.number().int().nonnegative().optional(),
    compactionKeepRecentTokens: z.number().int().nonnegative().optional(),
  }),
  output: z.object({ model: gatewayModelSchema, models: z.array(gatewayModelSchema) }),
});

export const deleteGatewayModelRpc = defineRpc({
  name: "devbox.gateway.delete_model",
  input: z.object({ alias: z.string().min(1).max(64) }),
  output: z.object({ deleted: z.string(), models: z.array(gatewayModelSchema) }),
});

export const updateGatewayModelRpc = defineRpc({
  name: "devbox.gateway.update_model",
  input: z.object({
    alias: z.string().min(1).max(64),
    contextWindow: z.number().int().min(1024).max(10_000_000).optional(),
    reasoning: z.boolean().optional(),
    vision: z.boolean().optional(),
    compactionReserveTokens: z.number().int().nonnegative().optional(),
    compactionKeepRecentTokens: z.number().int().nonnegative().optional(),
    apiKey: z.string().max(8192).optional(),
  }),
  output: z.object({ model: gatewayModelSchema, models: z.array(gatewayModelSchema) }),
});
