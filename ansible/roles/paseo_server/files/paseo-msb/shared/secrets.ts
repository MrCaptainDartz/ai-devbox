import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_WORKSPACE_SECRETS = 16;
export const MAX_SECRET_HOSTS = 16;
export const MAX_FORGE_API_HOSTS = 8;
export const SECRET_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const SECRET_ENV_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const FORGE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const FORGE_SSH_USER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const RESERVED_FORGE_NAMES = new Set(["public", "none", "all", "bot", "_bot", "_scratch"]);
const SECRET_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;
const IPV4_RE = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

// Basic format checks for quick UI feedback; devbox-workspace / devbox-relay-key enforce authoritative rules.
export function validateSecretName(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return "Secret name is required.";
  if (!SECRET_NAME_RE.test(s)) return "Name must match [a-z0-9][a-z0-9_-]* (max 32 chars).";
  return null;
}

export function validateSecretEnv(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  if (!s) return "Environment variable name is required.";
  if (!SECRET_ENV_RE.test(s)) return "Env variable must be uppercase letters, digits, and '_' (starting with A-Z).";
  return null;
}

export function parseSecretHosts(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const h = part.trim().toLowerCase();
    if (h && !seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out;
}

export function validateSecretHost(raw: string): string | null {
  const h = raw.trim().toLowerCase();
  if (!h) return "Empty host.";
  const ip = h.match(IPV4_RE);
  if (ip) {
    return ip.slice(1).every((o) => Number(o) <= 255) ? null : `Invalid IPv4 address '${raw}'.`;
  }
  if (h.length > 253 || !SECRET_DOMAIN_RE.test(h)) {
    return `Invalid host '${raw}' (expected a domain name or IPv4 address).`;
  }
  return null;
}

export function validateSecretHosts(hosts: readonly string[]): string | null {
  if (hosts.length === 0) return "At least one allowed host is required.";
  if (hosts.length > MAX_SECRET_HOSTS) return `Too many hosts (max ${MAX_SECRET_HOSTS}).`;
  for (const h of hosts) {
    const err = validateSecretHost(h);
    if (err) return err;
  }
  return null;
}

export function validateForgeName(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return "Forge name is required.";
  if (!FORGE_NAME_RE.test(s)) return "Name must match [a-z0-9][a-z0-9-]* (max 32 chars).";
  if (RESERVED_FORGE_NAMES.has(s)) return `Forge name '${s}' is reserved.`;
  return null;
}

export function validateForgeApiHosts(hosts: readonly string[]): string | null {
  if (hosts.length > MAX_FORGE_API_HOSTS) return `Too many API hosts (max ${MAX_FORGE_API_HOSTS}).`;
  for (const raw of hosts) {
    const h = raw.trim().toLowerCase();
    if (!h || h.length > 253 || IPV4_RE.test(h) || !SECRET_DOMAIN_RE.test(h)) {
      return `Invalid API host '${raw}' (expected a qualified domain name).`;
    }
  }
  return null;
}

export function formatSecretEndpoint(hosts: readonly string[], port: number): string {
  const suffix = port !== 443 ? `:${port}` : "";
  if (hosts.length === 0) return "";
  if (hosts.length === 1) return `${hosts[0]}${suffix}`;
  return `${hosts[0]}${suffix} +${hosts.length - 1}`;
}

export const secretMetadataSchema = z.object({
  name: z.string(),
  env: z.string(),
  hosts: z.array(z.string()),
  port: z.number().int().min(1).max(65535),
  description: z.string(),
  updatedAt: z.string(),
  usedByCount: z.number().int().nonnegative(),
});

export type SecretMetadata = z.infer<typeof secretMetadataSchema>;

export const listSecretsRpc = defineRpc({
  name: "devbox.secrets.list",
  input: z.object({}),
  output: z.object({ secrets: z.array(secretMetadataSchema) }),
});

export const upsertSecretRpc = defineRpc({
  name: "devbox.secrets.upsert",
  input: z.object({
    name: z.string().min(1).max(32),
    env: z.string().min(1).max(64),
    hosts: z.array(z.string().min(1)).min(1).max(MAX_SECRET_HOSTS),
    port: z.number().int().min(1).max(65535).optional(),
    description: z.string().max(200).optional(),
    value: z.string().min(1).max(8192),
  }),
  output: z.object({ secret: secretMetadataSchema }),
});

export const deleteSecretRpc = defineRpc({
  name: "devbox.secrets.delete",
  input: z.object({ name: z.string().min(1).max(32) }),
  output: z.object({
    deleted: z.string(),
    affectedInstances: z.array(z.string()),
  }),
});

export const forgeCredentialSchema = z.object({
  name: z.string(),
  host: z.string(),
  port: z.number().int().min(1).max(65535),
  sshUser: z.string(),
  apiHosts: z.array(z.string()),
  lfsBase: z.string(),
  hasToken: z.boolean(),
  tokenUpdatedAt: z.string(),
  hasSshKey: z.boolean(),
  sshKeyType: z.string(),
  sshFingerprint: z.string(),
  sshPublicKey: z.string(),
  sshUpdatedAt: z.string(),
  activeWorkspaces: z.number().int().nonnegative(),
  importedProjects: z.number().int().nonnegative(),
});

export type ForgeCredential = z.infer<typeof forgeCredentialSchema>;

export const scannedHostKeySchema = z.object({
  hostKey: z.string(),
  keyType: z.string(),
  fingerprint: z.string(),
});

export type ScannedHostKey = z.infer<typeof scannedHostKeySchema>;

export const listForgeCredentialsRpc = defineRpc({
  name: "devbox.forges.list",
  input: z.object({}),
  output: z.object({ forges: z.array(forgeCredentialSchema) }),
});

export const addForgeRpc = defineRpc({
  name: "devbox.forges.add",
  input: z.object({
    name: z.string().min(1).max(32),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535).optional(),
    sshUser: z.string().min(1).max(32).optional(),
    apiHosts: z.array(z.string().min(1)).max(MAX_FORGE_API_HOSTS).optional(),
    lfsBase: z.string().max(256).optional(),
    hostKey: z.string().min(1).max(4096),
    generateSshKey: z.boolean().optional(),
    privateKey: z.string().max(16384).optional(),
  }),
  output: z.object({ forge: forgeCredentialSchema }),
});

export const deleteForgeRpc = defineRpc({
  name: "devbox.forges.delete",
  input: z.object({ forge: z.string().min(1).max(32) }),
  output: z.object({
    deleted: z.string(),
    destroyedArchives: z.array(z.string()),
  }),
});

export const scanForgeHostKeyRpc = defineRpc({
  name: "devbox.forges.scan_host_key",
  input: z.object({
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535).optional(),
  }),
  output: z.object({
    host: z.string(),
    port: z.number().int().min(1).max(65535),
    keys: z.array(scannedHostKeySchema),
  }),
});

export const updateForgeTokenRpc = defineRpc({
  name: "devbox.forges.set_token",
  input: z.object({
    forge: z.string().min(1).max(32),
    token: z.string().min(1).max(8192),
  }),
  output: z.object({
    name: z.string(),
    hasToken: z.boolean(),
    tokenUpdatedAt: z.string(),
  }),
});

export const deleteForgeTokenRpc = defineRpc({
  name: "devbox.forges.delete_token",
  input: z.object({ forge: z.string().min(1).max(32) }),
  output: z.object({
    name: z.string(),
    hasToken: z.boolean(),
    tokenUpdatedAt: z.string(),
  }),
});

export const updateForgeSshKeyRpc = defineRpc({
  name: "devbox.forges.set_ssh_key",
  input: z.object({
    forge: z.string().min(1).max(32),
    privateKey: z.string().min(1).max(16384),
  }),
  output: z.object({
    name: z.string(),
    hasKey: z.boolean(),
    keyType: z.string(),
    fingerprint: z.string(),
    publicKey: z.string(),
    updatedAt: z.string(),
  }),
});

export const generateForgeSshKeyRpc = defineRpc({
  name: "devbox.forges.gen_ssh_key",
  input: z.object({ forge: z.string().min(1).max(32) }),
  output: z.object({
    name: z.string(),
    hasKey: z.boolean(),
    keyType: z.string(),
    fingerprint: z.string(),
    publicKey: z.string(),
    updatedAt: z.string(),
  }),
});
