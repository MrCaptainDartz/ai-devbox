import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_LAN_RULES = 16;

export const normalizeLanRule = (rule: string): string => {
  const cleaned = rule.trim().toLowerCase();
  return cleaned.endsWith(":icmp") ? `${cleaned.slice(0, -5)}:icmpv4` : cleaned;
};

export const normalizeLanRules = (rules: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rules) {
    const cleaned = normalizeLanRule(r);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
};

export const parseLanRules = (raw: string): string[] => normalizeLanRules(raw.split(/[\s,;]+/));

// Grammar: private or RFC1918 IPv4/CIDR with optional :protocol or :(tcp|udp):ports.
export function validateLanRule(rule: string): string | null {
  const parts = normalizeLanRule(rule).split(":");
  if (parts.length > 3) {
    return `Invalid rule '${rule}': expected '<target>', '<target>:(icmp|icmpv4|tcp|udp)', or '<target>:(tcp|udp):<port[-port]>'.`;
  }
  const target = parts[0];
  if (target !== "private") {
    const m = target.match(/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})(?:\/([1-9]\d?))?$/);
    if (!m) return `Invalid target '${target}': expected 'private' or an RFC1918 IPv4/CIDR.`;
    const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (octets.some((o) => o > 255)) return `Invalid IPv4 address in '${rule}'.`;
    const prefix = m[5] !== undefined ? Number(m[5]) : 32;
    if (prefix < 8 || prefix > 32) return `Invalid CIDR prefix in '${rule}' (must be /8 to /32).`;
    const [a, b, c, d] = octets;
    const ipNum = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
    const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
    if (((ipNum & mask) >>> 0) !== ipNum) return `Non-canonical CIDR '${target}' (host bits set).`;
    const isRfc1918 = (a === 10 && prefix >= 8) || (a === 172 && b >= 16 && b <= 31 && prefix >= 12) || (a === 192 && b === 168 && prefix >= 16);
    if (!isRfc1918) return `Target '${target}' is outside RFC1918 private networks (10/8, 172.16/12, 192.168/16).`;
  }
  if (parts.length === 2 && parts[1] !== "icmpv4" && parts[1] !== "tcp" && parts[1] !== "udp") {
    return `Invalid protocol '${parts[1]}' in '${rule}' (expected icmp, icmpv4, tcp, or udp).`;
  }
  if (parts.length === 3) {
    const [, proto, ports] = parts;
    if (proto !== "tcp" && proto !== "udp") return `Invalid protocol '${proto}' in '${rule}' (expected tcp or udp with ports).`;
    const pm = ports.match(/^([1-9][0-9]{0,4})(?:-([1-9][0-9]{0,4}))?$/);
    if (!pm) return `Invalid port specification '${ports}' in '${rule}'.`;
    const p1 = Number(pm[1]), p2 = pm[2] !== undefined ? Number(pm[2]) : p1;
    if (p1 < 1 || p2 > 65535 || p1 > p2) return `Invalid port range '${ports}' in '${rule}' (must be 1..65535).`;
  }
  return null;
}

export function validateLanRules(rules: readonly string[]): string | null {
  if (rules.length === 0) return "At least one LAN allow rule is required (e.g. 'private' or '10.20.53.0/24:tcp:22').";
  if (rules.length > MAX_LAN_RULES) return `Too many LAN rules (max ${MAX_LAN_RULES}).`;
  for (const r of rules) {
    const err = validateLanRule(r);
    if (err) return err;
  }
  return null;
}

export const approvalSecretPreviewSchema = z.object({
  name: z.string(),
  env: z.string(),
  hosts: z.array(z.string()),
  port: z.number().int().min(1).max(65535),
  description: z.string(),
});

export type ApprovalSecretPreview = z.infer<typeof approvalSecretPreviewSchema>;

export const workspaceApprovalRequestSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  project: z.string(),
  branch: z.string().optional(),
  baseBranch: z.string().optional(),
  title: z.string().optional(),
  memoryGb: z.number().int().positive().optional(),
  internet: z.enum(["allow", "inference", "deny"]).optional(),
  forgeAccess: z.boolean().optional(),
  reason: z.string(),
  proposedLanAllow: z.array(z.string()),
  proposedSecrets: z.array(approvalSecretPreviewSchema),
  createdAt: z.string(),
});

export type WorkspaceApprovalRequest = z.infer<typeof workspaceApprovalRequestSchema>;

export const listWorkspaceApprovalsRpc = defineRpc({
  name: "devbox.approvals.list",
  input: z.object({ agentId: z.string().optional() }),
  output: z.object({ requests: z.array(workspaceApprovalRequestSchema) }),
});

export const resolveWorkspaceApprovalRpc = defineRpc({
  name: "devbox.approvals.resolve",
  input: z.object({
    id: z.string().min(1),
    approved: z.boolean(),
    lanAllow: z.array(z.string()).optional(),
    secrets: z.array(z.string()).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    lanAllow: z.array(z.string()).optional(),
    secrets: z.array(z.string()).optional(),
  }),
});
