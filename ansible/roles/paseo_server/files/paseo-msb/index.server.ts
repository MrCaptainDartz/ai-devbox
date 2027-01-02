import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, dirname, resolve } from "node:path";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { defineAgentTool, type PluginLaunchWrap, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { readLivePiModelAliases, registerAgentsAndGateway } from "./server/agents";
import { RUNTIME_CONFIG } from "./server/config";
import { registerHealth } from "./server/health";
import { registerSettings } from "./server/settings";
import { registerSkills } from "./server/skills";
import { registerOllamaUsageSource } from "./server/ollama-usage";
import { WORKER_MEMORY_DEFAULT_GB, WORKER_MEMORY_PRESETS_GB } from "./shared/config";
import { branchNameFromRef, sanitizeBranchName } from "./shared/git";
import {
  listWorkspaceApprovalsRpc,
  normalizeLanRules,
  resolveWorkspaceApprovalRpc,
  validateLanRules,
  type ApprovalSecretPreview,
  type WorkspaceApprovalRequest,
} from "./shared/lan";
import { listPortsRpc, startPortForwardRpc, stopPortForwardRpc, type PortForward } from "./shared/ports";
import {
  getSandboxStatusRpc,
  rebuildSandboxRpc,
  setSandboxKeepAliveRpc,
  setSandboxPowerRpc,
  type InternetPolicy,
  type SandboxRebuildState,
  type SandboxStatus,
} from "./shared/sandbox";
import {
  addForgeRpc,
  deleteForgeRpc,
  deleteForgeTokenRpc,
  deleteSecretRpc,
  FORGE_SSH_USER_RE,
  formatSecretEndpoint,
  generateForgeSshKeyRpc,
  listForgeCredentialsRpc,
  listSecretsRpc,
  MAX_WORKSPACE_SECRETS,
  scanForgeHostKeyRpc,
  SECRET_NAME_RE,
  updateForgeSshKeyRpc,
  updateForgeTokenRpc,
  upsertSecretRpc,
  validateForgeApiHosts,
  validateForgeName,
  validateSecretEnv,
  validateSecretHost,
  validateSecretHosts,
  validateSecretName,
  type ForgeCredential,
  type ScannedHostKey,
  type SecretMetadata,
} from "./shared/secrets";
import {
  deleteProjectRpc,
  FORGE_RE,
  HTTPS_URL_RE,
  importProjectRpc,
  listProjectsRpc,
  PROJECT_ID_RE,
  REPO_RE,
  syncProjectsRpc,
} from "./shared/projects";

const execFileAsync = promisify(execFile);

const {
  sandboxUser: SANDBOX_USER,
  helperBin: HELPER_BIN,
  wrapBin: WRAP_BIN,
  paseoBin: PASEO_BIN,
  sshHost: SSH_HOST,
  endpointKey: ENDPOINT_KEY,
  lanEnabled: LAN_ENABLED,
  forwardPortBase: FORWARD_PORT_BASE,
  forwardPortSpan: FORWARD_PORT_SPAN,
  forwardTlsHost: FORWARD_TLS_HOST,
  forwardTlsCertFile: FORWARD_TLS_CERT_FILE,
  forwardTlsKeyFile: FORWARD_TLS_KEY_FILE,
  agents: ENABLED_AGENTS,
  models: MODEL_ALIASES,
} = RUNTIME_CONFIG;
const PI_ENABLED = (ENABLED_AGENTS as readonly string[]).includes("pi");
const AGY_ENABLED = (ENABLED_AGENTS as readonly string[]).includes("antigravity");
const VIBE_ENABLED = (ENABLED_AGENTS as readonly string[]).includes("mistral-vibe");
function getWorkerModelHints(): { defaultProvider: string; altProviders: string[] } {
  const aliases = readLivePiModelAliases(RUNTIME_CONFIG.paseoUserHome, MODEL_ALIASES);
  const firstPiModel = aliases[0];
  const otherModels = aliases.slice(1);
  const defaultProvider = (PI_ENABLED && firstPiModel)
    ? `pi/devbox/${firstPiModel}`
    : AGY_ENABLED ? "antigravity"
      : VIBE_ENABLED ? "mistral-vibe"
        : `pi/devbox/${firstPiModel ?? "fast-cloud"}`;
  const altProviders: string[] = [
    ...(PI_ENABLED ? otherModels.map((m) => `pi/devbox/${m}`) : []),
    ...(AGY_ENABLED && defaultProvider !== "antigravity" ? ["antigravity"] : []),
    ...(VIBE_ENABLED && defaultProvider !== "mistral-vibe" ? ["mistral-vibe"] : []),
  ];
  return { defaultProvider, altProviders };
}
const IMPORT_BIN = "/usr/local/bin/devbox-import";
const PROJECTS_ROOT = resolve(RUNTIME_CONFIG.projectsRoot);
const NATIVE_BOT_ENABLED = Boolean(RUNTIME_CONFIG.nativeBotEnabled);
const BOT_ROOT = NATIVE_BOT_ENABLED ? resolve(RUNTIME_CONFIG.botRoot) : null;
const BOTS_PLUGIN_ENABLED = Boolean(RUNTIME_CONFIG.botsPluginEnabled);
const BOTS_PLUGIN_ROOT = BOTS_PLUGIN_ENABLED ? resolve(RUNTIME_CONFIG.botsPluginRoot) : null;
const BOTS_PLUGIN_HOST_DIR = BOTS_PLUGIN_ENABLED ? resolve(RUNTIME_CONFIG.botsPluginHostDir) : null;
const BOTS_PLUGIN_SETTINGS_FILE = BOTS_PLUGIN_ENABLED ? resolve(RUNTIME_CONFIG.botsPluginSettingsFile) : null;
const WORK_ROOT = resolve(RUNTIME_CONFIG.workRoot);
const STATE_FILE = resolve(RUNTIME_CONFIG.stateFile);
const LAN_APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;

type SandboxMode = "worker" | "full" | "bot";
interface DeclaredForge { name: string; host: string; port: number; }
interface SandboxRecord {
  instance: string;
  mode: SandboxMode;
  port: number;
  projectRoot: string;
  sessionsDir: string;
  forge: string;
  repo: string;
  url?: string;
  branch: string;
  memoryMb?: number;
  lanAllow?: string[];
  secrets?: string[];
  internet?: InternetPolicy;
  forgeAccess?: boolean;
  keepAlive?: boolean;
  state?: string;
  archived?: boolean;
  imageKey?: string;
  imageDigest?: string;
  imageBuilt?: string;
  specHash?: string;
  rebuiltAt?: string;
  recipeOutdated?: boolean;
  configOutdated?: boolean;
  nightlyOutdated?: boolean;
  latestImageDigest?: string;
  latestImageBuilt?: string;
  createdAt: string;
}
type StateMap = Record<string, SandboxRecord>;
interface ProjectEntry { projectId?: string; id?: string; projectRootPath?: string; rootPath?: string; directory?: string; path?: string; cwd?: string; }
const projectEntryPath = (p: ProjectEntry): string | undefined => p.projectRootPath ?? p.rootPath ?? p.directory ?? p.path ?? p.cwd;
interface WorkspaceEntry { id?: string; workspaceId?: string; workspaceDirectory?: string; directory?: string; cwd?: string; path?: string; }
interface SyncResult { project: string; ok: boolean; sha?: string; error?: string; }
interface PendingApprovalRequest extends WorkspaceApprovalRequest {
  resolve: (decision: { approved: boolean; lanAllow?: string[]; secrets?: string[]; reason?: string }) => void;
}
interface ActivePortForward extends PortForward { proc: ChildProcess; closeTls?: () => void; }

const pendingApprovalRequests = new Map<string, PendingApprovalRequest>();
const activePortForwards = new Map<string, ActivePortForward>();
const reservedForwardPorts = new Set<number>();
const rebuildJobs = new Map<string, SandboxRebuildState>();
const REBUILD_RESULT_TTL_MS = 120_000;

function getRebuildState(instance: string): SandboxRebuildState | undefined {
  const job = rebuildJobs.get(instance);
  if (!job) return undefined;
  if (job.status !== "running" && job.finishedAt && Date.now() - Date.parse(job.finishedAt) > REBUILD_RESULT_TTL_MS) {
    rebuildJobs.delete(instance);
    return undefined;
  }
  return job;
}

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function unwrapList<T>(raw: unknown, key: "projects" | "workspaces"): T[] {
  if (Array.isArray(raw)) return raw as T[];
  const obj = raw as Record<string, unknown> | null;
  const list = obj?.[key] ?? obj?.entries;
  return Array.isArray(list) ? (list as T[]) : [];
}

function readJsonFile<T>(path: string, fallback: T): T {
  try { return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback; }
  catch { return fallback; }
}

let stateCache: StateMap | null = null;
let stateJsonCache = "";
let lastStateRefreshAt = 0;
const STATE_REFRESH_TTL_MS = 3_000;

const readState = (): StateMap => {
  if (stateCache) return stateCache;
  const s = readJsonFile<unknown>(STATE_FILE, {});
  stateCache = s && typeof s === "object" && !Array.isArray(s) ? (s as StateMap) : {};
  stateJsonCache = `${JSON.stringify(stateCache, null, 2)}\n`;
  return stateCache;
};

function writeState(state: StateMap): void {
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  stateCache = state;
  if (serialized === stateJsonCache) return;
  mkdirSync(dirname(STATE_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${STATE_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, serialized, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, STATE_FILE);
  stateJsonCache = serialized;
}

const realOrResolve = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
const isInside = (child: string, parent: string): boolean => {
  const c = realOrResolve(child), p = realOrResolve(parent);
  return c === p || c.startsWith(`${p}/`);
};
const BOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const botsPluginName = (p: string): string | null => {
  if (!BOTS_PLUGIN_HOST_DIR) return null;
  let realChild: string;
  try { realChild = realpathSync(p); } catch { return null; }
  const name = basename(realChild);
  return dirname(realChild) === realOrResolve(BOTS_PLUGIN_HOST_DIR) && BOT_NAME_RE.test(name) ? name : null;
};
const pluginBotIdFromPath = (p: string): string | null => {
  if (!BOTS_PLUGIN_ROOT || !BOTS_PLUGIN_HOST_DIR) return null;
  const resolved = resolve(p), parent = realOrResolve(dirname(resolved)), name = basename(resolved);
  const realRoot = realOrResolve(BOTS_PLUGIN_HOST_DIR);
  return (parent === realRoot || parent === BOTS_PLUGIN_ROOT || parent === BOTS_PLUGIN_HOST_DIR) && BOT_NAME_RE.test(name) ? name : null;
};

function findSandboxForPath(targetPath: string | null | undefined): SandboxRecord | null {
  if (!targetPath) return null;
  const realTarget = realOrResolve(resolve(targetPath));
  return Object.values(readState()).find((r) => {
    const p = realOrResolve(r.projectRoot);
    return realTarget === p || realTarget.startsWith(`${p}/`);
  }) ?? null;
}

function formatHelperError(stderr: string, fallback: unknown): Error {
  const detail = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^devbox-workspace:\s*rolling back\b/.test(l))
    .pop()
    ?.replace(/^(?:devbox-workspace|devbox-relay-key):\s*/, "");
  return new Error(detail || errMsg(fallback));
}

async function runHelper(args: string[], timeoutMs = 25_000): Promise<string> {
  try {
    const { stdout } = await execFileAsync("sudo", ["-n", "-u", SANDBOX_USER, HELPER_BIN, ...args], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (err) {
    const stderr = typeof (err as { stderr?: unknown })?.stderr === "string" ? (err as { stderr: string }).stderr : "";
    throw formatHelperError(stderr, err);
  }
}

// Pipe secret values over stdin so they never appear in argv, env, or host temp files.
function runHelperWithStdin(args: string[], stdinText: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolveOut, rejectOut) => {
    const child = spawn("sudo", ["-n", "-u", SANDBOX_USER, HELPER_BIN, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (err: Error | null, out = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectOut(err);
      else resolveOut(out.trim());
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 1_000).unref?.();
      finish(new Error("devbox-workspace timed out."));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { if (stdout.length < 4 * 1024 * 1024) stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { if (stderr.length < 1024 * 1024) stderr += chunk; });
    child.once("error", (err) => finish(err));
    child.once("close", (code) => {
      if (code === 0) finish(null, stdout);
      else finish(formatHelperError(stderr, `devbox-workspace exited with code ${code ?? "?"}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdinText, "utf8");
  });
}

async function listSecrets(): Promise<SecretMetadata[]> {
  const raw = JSON.parse(await runHelper(["secret", "list", "--json"], 10_000)) as unknown;
  return Array.isArray(raw) ? (raw as SecretMetadata[]) : [];
}

async function upsertSecret(input: {
  name: string;
  env: string;
  hosts: string[];
  port?: number;
  description?: string;
  value: string;
}): Promise<{ secret: SecretMetadata }> {
  const name = input.name.trim().toLowerCase();
  const env = input.env.trim().toUpperCase();
  const hosts = Array.from(new Set(input.hosts.map((h) => h.trim().toLowerCase()).filter(Boolean)));
  const port = input.port ?? 443;
  const description = (input.description ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").trim();

  const nameErr = validateSecretName(name);
  if (nameErr) throw new Error(nameErr);
  const envErr = validateSecretEnv(env);
  if (envErr) throw new Error(envErr);
  const hostErr = validateSecretHosts(hosts);
  if (hostErr) throw new Error(hostErr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port must be between 1 and 65535.");
  if (description.length > 200) throw new Error("Description must be at most 200 characters.");
  if (!input.value) throw new Error("Secret value is required.");
  if (Buffer.byteLength(input.value, "utf8") > 8192) throw new Error("Secret value exceeds 8192 bytes.");
  if (/[\0\r\n]/.test(input.value)) throw new Error("Secret value must be a single line.");

  const args = [
    "secret", "set", name,
    "--env", env,
    "--hosts", hosts.join(","),
    "--port", String(port),
    "--description", description,
  ];
  const out = await runHelperWithStdin(args, input.value, 10_000);
  const parsed = JSON.parse(out) as { secret: SecretMetadata };
  await refreshSandboxState(true);
  return { secret: parsed.secret };
}

async function deleteSecret(rawName: string): Promise<{ deleted: string; affectedInstances: string[] }> {
  const name = rawName.trim().toLowerCase();
  const nameErr = validateSecretName(name);
  if (nameErr) throw new Error(nameErr);
  const parsed = JSON.parse(await runHelper(["secret", "rm", name], 10_000)) as {
    deleted: string;
    affectedInstances: string[];
  };
  await refreshSandboxState(true);
  return {
    deleted: parsed.deleted ?? name,
    affectedInstances: Array.isArray(parsed.affectedInstances) ? parsed.affectedInstances : [],
  };
}

const FORGE_CACHE_TTL_MS = 15_000;
let forgesCache: { items: ForgeCredential[]; fetchedAt: number } | null = null;
const invalidateForgesCache = (): void => { forgesCache = null; };

async function listForgeCredentials(fresh = false): Promise<ForgeCredential[]> {
  if (!fresh && forgesCache && Date.now() - forgesCache.fetchedAt < FORGE_CACHE_TTL_MS) {
    return forgesCache.items;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await runHelper(["forge", "list", "--json"], 10_000)) as unknown;
  } catch (err) {
    if (!fresh && forgesCache) return forgesCache.items;
    throw err;
  }
  const projectCounts = new Map<string, number>();
  for (const d of listImportedProjectDirs()) {
    projectCounts.set(d.forge, (projectCounts.get(d.forge) ?? 0) + 1);
  }
  const items = (Array.isArray(raw) ? (raw as Array<Omit<ForgeCredential, "importedProjects">>) : []).map((f) => ({
    ...f,
    importedProjects: projectCounts.get(f.name) ?? 0,
  }));
  forgesCache = { items, fetchedAt: Date.now() };
  return items;
}

async function addForge(input: {
  name: string;
  host: string;
  port?: number;
  sshUser?: string;
  apiHosts?: string[];
  lfsBase?: string;
  hostKey: string;
  generateSshKey?: boolean;
  privateKey?: string;
}): Promise<{ forge: ForgeCredential }> {
  const name = input.name.trim().toLowerCase();
  const nameErr = validateForgeName(name);
  if (nameErr) throw new Error(nameErr);
  const host = input.host.trim().toLowerCase();
  const hostErr = validateSecretHost(host);
  if (hostErr) throw new Error(hostErr);
  const port = input.port ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SSH port must be between 1 and 65535.");
  const sshUser = (input.sshUser ?? "git").trim() || "git";
  if (!FORGE_SSH_USER_RE.test(sshUser)) throw new Error("Invalid SSH user.");
  const apiHosts = (input.apiHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean);
  const apiErr = validateForgeApiHosts(apiHosts);
  if (apiErr) throw new Error(apiErr);
  const lfsBase = (input.lfsBase ?? "").trim().replace(/\/+$/, "");
  if (lfsBase && !/^https:\/\/[A-Za-z0-9._:/-]+$/.test(lfsBase)) throw new Error("LFS base URL must be a valid https:// URL.");
  const hostKey = input.hostKey.trim();
  if (!hostKey || /[\0\r\n]/.test(hostKey)) throw new Error("SSH host key must be a single line.");
  const generateKey = input.generateSshKey !== false;
  const privateKey = input.privateKey ?? "";
  if (!generateKey) {
    if (!privateKey.trim()) throw new Error("SSH private key is required when key generation is disabled.");
    if (Buffer.byteLength(privateKey, "utf8") > 16384 || privateKey.includes("\0")) throw new Error("Invalid SSH private key.");
  }

  const payload = JSON.stringify({ host, port, sshUser, apiHosts, lfsBase, hostKey });
  const args = ["forge", "add", ...(generateKey ? ["--gen-key"] : []), name];
  const out = await runHelperWithStdin(args, payload, 15_000);
  let created = JSON.parse(out) as Omit<ForgeCredential, "importedProjects">;
  if (!generateKey) {
    try {
      const keyOut = await runHelperWithStdin(["forge", "ssh-key", name], privateKey, 10_000);
      const k = JSON.parse(keyOut) as { hasKey: boolean; keyType: string; fingerprint: string; publicKey: string; updatedAt: string };
      created = {
        ...created,
        hasSshKey: k.hasKey,
        sshKeyType: k.keyType,
        sshFingerprint: k.fingerprint,
        sshPublicKey: k.publicKey,
        sshUpdatedAt: k.updatedAt,
      };
    } catch (err) {
      await runHelper(["forge", "rm", name], 15_000).catch(() => {});
      throw err;
    }
  }
  invalidateForgesCache();
  await refreshSandboxState(true);
  return { forge: { ...created, importedProjects: 0 } };
}

async function deleteForge(rawForge: string): Promise<{ deleted: string; destroyedArchives: string[] }> {
  const forge = rawForge.trim().toLowerCase();
  const nameErr = validateForgeName(forge);
  if (nameErr) throw new Error(nameErr);
  const usedProjects = listImportedProjectDirs().filter((p) => p.forge === forge);
  if (usedProjects.length > 0) {
    throw new Error(`Cannot delete forge '${forge}': still used by ${usedProjects.length} imported project(s). Delete them in Projects first.`);
  }
  const out = await runHelper(["forge", "rm", forge], 120_000);
  const parsed = JSON.parse(out) as { deleted?: string; destroyedArchives?: string[] };
  invalidateForgesCache();
  await refreshSandboxState(true);
  return {
    deleted: parsed.deleted ?? forge,
    destroyedArchives: Array.isArray(parsed.destroyedArchives) ? parsed.destroyedArchives : [],
  };
}

async function scanForgeHostKey(rawHost: string, rawPort?: number): Promise<{ host: string; port: number; keys: ScannedHostKey[] }> {
  const host = rawHost.trim().toLowerCase();
  const hostErr = validateSecretHost(host);
  if (hostErr) throw new Error(hostErr);
  const port = rawPort ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SSH port must be between 1 and 65535.");
  const out = await runHelper(["forge", "scan-host-key", host, String(port)], 15_000);
  return JSON.parse(out) as { host: string; port: number; keys: ScannedHostKey[] };
}

async function updateForgeToken(rawForge: string, token: string): Promise<{ name: string; hasToken: boolean; tokenUpdatedAt: string }> {
  const forge = rawForge.trim().toLowerCase();
  const nameErr = validateForgeName(forge);
  if (nameErr) throw new Error(nameErr);
  if (!token) throw new Error("API token is required.");
  if (Buffer.byteLength(token, "utf8") > 8192) throw new Error("Forge API token exceeds 8192 bytes.");
  if (/[\0\r\n]/.test(token)) throw new Error("Forge API token must be a single line.");
  const out = await runHelperWithStdin(["forge", "token", forge], token, 10_000);
  invalidateForgesCache();
  return JSON.parse(out) as { name: string; hasToken: boolean; tokenUpdatedAt: string };
}

async function deleteForgeToken(rawForge: string): Promise<{ name: string; hasToken: boolean; tokenUpdatedAt: string }> {
  const forge = rawForge.trim().toLowerCase();
  const nameErr = validateForgeName(forge);
  if (nameErr) throw new Error(nameErr);
  const out = await runHelper(["forge", "rm-token", forge], 10_000);
  invalidateForgesCache();
  return JSON.parse(out) as { name: string; hasToken: boolean; tokenUpdatedAt: string };
}

async function updateForgeSshKey(
  rawForge: string,
  privateKey: string,
): Promise<{ name: string; hasKey: boolean; keyType: string; fingerprint: string; publicKey: string; updatedAt: string }> {
  const forge = rawForge.trim().toLowerCase();
  const nameErr = validateForgeName(forge);
  if (nameErr) throw new Error(nameErr);
  if (!privateKey.trim()) throw new Error("SSH private key is required.");
  if (Buffer.byteLength(privateKey, "utf8") > 16384) throw new Error("SSH private key exceeds 16384 bytes.");
  if (privateKey.includes("\0")) throw new Error("Invalid SSH private key.");
  const out = await runHelperWithStdin(["forge", "ssh-key", forge], privateKey, 10_000);
  invalidateForgesCache();
  return JSON.parse(out) as { name: string; hasKey: boolean; keyType: string; fingerprint: string; publicKey: string; updatedAt: string };
}

async function generateForgeSshKey(
  rawForge: string,
): Promise<{ name: string; hasKey: boolean; keyType: string; fingerprint: string; publicKey: string; updatedAt: string }> {
  const forge = rawForge.trim().toLowerCase();
  const nameErr = validateForgeName(forge);
  if (nameErr) throw new Error(nameErr);
  const out = await runHelper(["forge", "gen-ssh-key", forge], 15_000);
  invalidateForgesCache();
  return JSON.parse(out) as { name: string; hasKey: boolean; keyType: string; fingerprint: string; publicKey: string; updatedAt: string };
}

// Only invoked on host-owned PROJECTS_ROOT mirrors (never guest-writable clones).
async function safeHostGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "/usr/bin/git",
    [
      "-C", cwd, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
      "-c", "core.sshCommand=/bin/false", "-c", "credential.helper=",
      "-c", "gpg.program=/bin/false", "-c", "gpg.ssh.program=/bin/false", "-c", "log.showSignature=false",
      ...args,
    ],
    { timeout: 10_000 },
  );
  return stdout.trim();
}

function extractOwnerRepo(pathPart: string): string | null {
  const m = pathPart.replace(/^\/+/, "").replace(/\.git$/, "").match(REPO_RE);
  if (!m) return null;
  const [owner, name] = m[1].split("/");
  return owner === "." || owner === ".." || name === "." || name === ".." ? null : m[1];
}

function parseRepoOrigin(originUrl: string, forges: DeclaredForge[]): { forge: string; repo?: string; url?: string; label: string } {
  const trimmed = originUrl.trim();
  if (/^(ssh|https):\/\//i.test(trimmed)) {
    let parsed: URL;
    try { parsed = new URL(trimmed); } catch { throw new Error(`Invalid origin URL '${trimmed}'.`); }
    const hostname = parsed.hostname.toLowerCase();
    const port = parsed.port ? Number(parsed.port) : null;
    const ownerRepo = extractOwnerRepo(parsed.pathname);
    for (const f of forges) {
      if (hostname !== f.host.toLowerCase() || (parsed.protocol === "ssh:" && port !== null && f.port && port !== f.port)) continue;
      if (!ownerRepo) throw new Error(`Cannot extract owner/name from forge URL '${trimmed}'.`);
      return { forge: f.name, repo: ownerRepo, label: ownerRepo };
    }
    if (parsed.protocol === "https:") return { forge: "public", url: trimmed, label: ownerRepo ?? basename(parsed.pathname, ".git") };
    throw new Error(`Unsupported SSH origin host '${hostname}'.`);
  }
  const scp = trimmed.match(/^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(.+)$/);
  if (scp) {
    const hostname = scp[1].toLowerCase(), ownerRepo = extractOwnerRepo(scp[2]);
    const match = forges.find((f) => hostname === f.host.toLowerCase());
    if (match && ownerRepo) return { forge: match.name, repo: ownerRepo, label: ownerRepo };
  }
  throw new Error(`Unsupported origin URL '${trimmed}': must match a declared forge or https:// URL.`);
}

const sanitizeBranch = (raw: string | undefined, fallback: string): string => sanitizeBranchName(raw) || fallback;

function sanitizeSlug(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return !cleaned || cleaned === "." || cleaned === ".." ? fallback : cleaned;
}

const makeInstanceSlug = (mode: SandboxMode, hasLan = false): string =>
  `${mode === "full" ? "wfull" : hasLan ? "wlan" : "w"}${Math.floor(Date.now() / 1000).toString(36)}${randomBytes(3).toString("hex")}`.slice(0, 24);

const isProjectSandboxMode = (mode: SandboxMode | undefined): boolean => mode === "worker" || mode === "full";

function isTcpReachable(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((done) => {
    const sock = createConnection({ host: SSH_HOST, port });
    const finish = (ok: boolean) => { sock.removeAllListeners(); sock.destroy(); done(ok); };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

let refreshInFlight: Promise<StateMap> | null = null;

async function refreshSandboxState(fresh = false, throwOnError = false): Promise<StateMap> {
  if (!fresh && stateCache && Date.now() - lastStateRefreshAt < STATE_REFRESH_TTL_MS) return stateCache;
  if (refreshInFlight && !fresh) return refreshInFlight.catch(() => readState());
  while (refreshInFlight) await refreshInFlight.catch(() => undefined);
  const run = (async () => {
    const startedAt = Date.now();
    try {
      const list = JSON.parse(await runHelper(["ls", "--json"], 10_000)) as Array<
        Partial<SandboxRecord> & { instance: string; port: number; projectRoot: string; forge: string; repo: string; branch: string; created?: string }
      >;
      const next: StateMap = {};
      for (const item of list) {
        if (!item.projectRoot) continue;
        const resolvedMode: SandboxMode =
          item.mode === "bot" || item.projectRoot.includes("/_bot/") ? "bot"
            : item.mode === "full" || item.instance.startsWith("wfull") ? "full"
              : "worker";
        next[item.projectRoot] = {
          instance: item.instance,
          mode: resolvedMode,
          port: item.port,
          projectRoot: item.projectRoot,
          sessionsDir: item.sessionsDir ?? `${dirname(item.projectRoot)}/.devbox/sessions`,
          forge: item.forge,
          repo: item.repo,
          ...(item.url ? { url: item.url } : {}),
          branch: item.branch,
          ...(typeof item.memoryMb === "number" && item.memoryMb > 0 ? { memoryMb: item.memoryMb } : {}),
          ...(Array.isArray(item.lanAllow) && item.lanAllow.length > 0 ? { lanAllow: item.lanAllow } : {}),
          ...(Array.isArray(item.secrets) && item.secrets.length > 0 ? { secrets: item.secrets.filter((s): s is string => typeof s === "string" && SECRET_NAME_RE.test(s)) } : {}),
          ...(item.internet === "inference" || item.internet === "deny" ? { internet: item.internet } : {}),
          ...(item.forgeAccess === false ? { forgeAccess: false } : {}),
          ...(item.keepAlive === true ? { keepAlive: true } : {}),
          ...(item.state ? { state: item.state } : {}),
          ...(item.archived ? { archived: true } : {}),
          ...(item.imageKey ? { imageKey: item.imageKey } : {}),
          ...(item.imageDigest ? { imageDigest: item.imageDigest } : {}),
          ...(item.imageBuilt ? { imageBuilt: item.imageBuilt } : {}),
          ...(item.specHash ? { specHash: item.specHash } : {}),
          ...(item.rebuiltAt ? { rebuiltAt: item.rebuiltAt } : {}),
          ...(typeof item.recipeOutdated === "boolean" ? { recipeOutdated: item.recipeOutdated } : {}),
          ...(typeof item.configOutdated === "boolean" ? { configOutdated: item.configOutdated } : {}),
          ...(typeof item.nightlyOutdated === "boolean" ? { nightlyOutdated: item.nightlyOutdated } : {}),
          ...(item.latestImageDigest ? { latestImageDigest: item.latestImageDigest } : {}),
          ...(item.latestImageBuilt ? { latestImageBuilt: item.latestImageBuilt } : {}),
          createdAt: item.created ?? new Date().toISOString(),
        };
      }
      // Preserve sandboxes created concurrently while `ls --json` was in flight.
      for (const [key, existing] of Object.entries(readState())) {
        if (!next[key] && Date.parse(existing.createdAt) >= startedAt - 2_000) next[key] = existing;
      }
      lastStateRefreshAt = Date.now();
      writeState(next);
      return next;
    } catch (err) {
      if (throwOnError) throw err;
      return readState();
    }
  })();
  refreshInFlight = run;
  return run.finally(() => { if (refreshInFlight === run) refreshInFlight = null; });
}

async function resolveSandbox(cwd: string | null | undefined): Promise<SandboxRecord | null> {
  if (!cwd) return null;
  const cached = findSandboxForPath(cwd);
  if (cached) return cached;
  if (isInside(cwd, WORK_ROOT) || (BOTS_PLUGIN_HOST_DIR && isInside(cwd, BOTS_PLUGIN_HOST_DIR))) {
    await refreshSandboxState(true);
    return findSandboxForPath(cwd);
  }
  return null;
}

function parseOptionalInternet(raw: unknown): InternetPolicy {
  if (raw === undefined || raw === null || raw === "" || raw === "allow") return "allow";
  if (raw === "inference" || raw === "deny") return raw;
  throw new Error(`[paseo-msb] Invalid 'paseo-msb.internet' value '${String(raw).slice(0, 32)}' (expected 'allow', 'inference', or 'deny').`);
}

function parseOptionalForgeAccess(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === true) return true;
  if (raw === false) return false;
  throw new Error("[paseo-msb] 'paseo-msb.forgeAccess' must be a boolean.");
}

const hasDeclaredForge = (record: { mode: SandboxMode; forge: string }): boolean =>
  record.mode !== "bot" && record.forge !== "none" && record.forge !== "public";

function parseOptionalLanAllow(rawRules: unknown): string[] {
  if (rawRules === undefined || rawRules === null) return [];
  if (Array.isArray(rawRules) && rawRules.length === 0) return [];
  if (!LAN_ENABLED) throw new Error("[paseo-msb] LAN access is disabled by host policy.");
  if (!Array.isArray(rawRules) || !rawRules.every((r) => typeof r === "string")) {
    throw new Error("[paseo-msb] 'paseo-msb.lanAllow' must be an array of rule strings.");
  }
  const lanAllow = normalizeLanRules(rawRules as string[]);
  const lanErr = validateLanRules(lanAllow);
  if (lanErr) throw new Error(`[paseo-msb] Invalid LAN allow rules: ${lanErr}`);
  return lanAllow;
}

function parseOptionalSecrets(rawSecrets: unknown): string[] {
  if (rawSecrets === undefined || rawSecrets === null) return [];
  if (Array.isArray(rawSecrets) && rawSecrets.length === 0) return [];
  if (!Array.isArray(rawSecrets) || !rawSecrets.every((s) => typeof s === "string")) {
    throw new Error("[paseo-msb] 'paseo-msb.secrets' must be an array of secret names.");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawSecrets as string[]) {
    const s = raw.trim().toLowerCase();
    if (!s) continue;
    if (!SECRET_NAME_RE.test(s)) throw new Error(`[paseo-msb] Invalid secret name '${raw.slice(0, 40)}'.`);
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  if (out.length > MAX_WORKSPACE_SECRETS) {
    throw new Error(`[paseo-msb] Too many secrets (max ${MAX_WORKSPACE_SECRETS}).`);
  }
  return out;
}

function requireSandboxOrThrow(record: SandboxRecord | null, cwd: string | null | undefined, action: string): SandboxRecord {
  if (!record) throw new Error(`[paseo-msb] Refused ${action} for '${cwd ?? "(unknown)"}': host execution is disabled.`);
  return record;
}

async function ensureSandboxRunning(record: SandboxRecord): Promise<SandboxRecord> {
  // Check actual msb VM state as well as TCP: `msb ssh serve` stays listening when the VM is stopped.
  const recentlyCreated = !record.archived && record.state === "running" && Date.now() - Date.parse(record.createdAt) < STATE_REFRESH_TTL_MS;
  const fresh = recentlyCreated ? record : ((await refreshSandboxState())[record.projectRoot] ?? record);
  if (!fresh.archived && fresh.state === "running" && (await isTcpReachable(fresh.port))) return fresh;
  const parsed = JSON.parse(await runHelper(["resume", fresh.instance], 25_000)) as { connection?: { port?: number }; port?: number };
  const updated: SandboxRecord = { ...fresh, port: parsed.connection?.port ?? parsed.port ?? fresh.port, state: "running", archived: false };
  const state = { ...readState(), [fresh.projectRoot]: updated };
  writeState(state);
  return updated;
}

const guestCwdFor = (record: SandboxRecord, cwd: string): string => {
  const realCwd = realOrResolve(cwd), realRoot = realOrResolve(record.projectRoot);
  if (realCwd === realRoot) return record.projectRoot;
  if (realCwd.startsWith(`${realRoot}/`)) return `${record.projectRoot}${realCwd.slice(realRoot.length)}`;
  return cwd;
};

const buildWrap = (kind: "agent" | "terminal" | "command", record: SandboxRecord, cwd: string, disableAskQuestions = false): PluginLaunchWrap => {
  const wrapMode = record.mode;
  return [WRAP_BIN, kind, disableAskQuestions ? `${wrapMode}+noask` : wrapMode, record.instance, String(record.port), guestCwdFor(record, cwd), record.sessionsDir || "-"];
};

const sandboxMeta = (record: SandboxRecord) => ({
  mode: record.mode,
  instance: record.instance,
  port: record.port,
  sessionsDir: record.sessionsDir,
  repo: record.repo,
  branch: record.branch,
  hasForge: hasDeclaredForge(record),
  ...(record.memoryMb ? { memoryMb: record.memoryMb } : {}),
  ...(record.lanAllow?.length ? { lanAllow: record.lanAllow } : {}),
  ...(record.secrets?.length ? { secrets: record.secrets } : {}),
  ...(record.internet && record.internet !== "allow" ? { internet: record.internet } : {}),
  ...(record.forgeAccess === false ? { forgeAccess: false } : {}),
});

const formatMemGb = (mb: number | undefined): string =>
  mb ? `${Math.round(mb / 1024)}G` : `${WORKER_MEMORY_DEFAULT_GB}G`;
const memoryCliArgs = (gb: number | undefined): string[] =>
  gb ? ["--memory-gb", String(gb)] : [];

function parseOptionalMemoryGb(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  let gb: number | null = null;
  if (typeof raw === "number" && Number.isInteger(raw)) {
    gb = raw;
  } else if (typeof raw === "string") {
    const m = raw.trim().match(/^(\d+)[Gg]?$/);
    if (m) gb = Number(m[1]);
  }
  if (gb === null || !WORKER_MEMORY_PRESETS_GB.includes(gb)) {
    const preview = String(raw).slice(0, 64);
    throw new Error(`[paseo-msb] Unsupported workspace memory '${preview}' (allowed on this host: ${WORKER_MEMORY_PRESETS_GB.map((g) => `${g}G`).join(", ")}).`);
  }
  return gb;
}

const FORWARD_TLS_GROUPS = "X25519MLKEM768:SecP384r1MLKEM1024:P-384:X25519";
const IPV6_LOOPBACK_HEX = "00000000000000000000000001000000|00000000000000000000000000000000|0000000000000000FFFF00000100007F";

const toPortForward = ({ proc: _proc, closeTls: _closeTls, ...entry }: ActivePortForward): PortForward => entry;

const toSandboxStatus = (record: SandboxRecord): SandboxStatus => {
  const rebuild = getRebuildState(record.instance);
  return {
    instance: record.instance,
    mode: record.mode,
    state: record.state ?? "unknown",
    ...(record.memoryMb ? { memoryMb: record.memoryMb } : {}),
    lanAllow: record.lanAllow ?? [],
    secrets: record.secrets ?? [],
    internet: record.internet ?? "allow",
    hasForge: hasDeclaredForge(record),
    forgeAccess: hasDeclaredForge(record) && record.forgeAccess !== false,
    keepAlive: Boolean(record.keepAlive),
    ...(record.imageKey ? { imageKey: record.imageKey } : {}),
    ...(record.imageDigest ? { imageDigest: record.imageDigest } : {}),
    ...(record.imageBuilt ? { imageBuilt: record.imageBuilt } : {}),
    ...(record.specHash ? { specHash: record.specHash } : {}),
    ...(record.rebuiltAt ? { rebuiltAt: record.rebuiltAt } : {}),
    createdAt: record.createdAt,
    recipeOutdated: Boolean(record.recipeOutdated),
    configOutdated: Boolean(record.configOutdated),
    nightlyOutdated: Boolean(record.nightlyOutdated),
    ...(record.latestImageDigest ? { latestImageDigest: record.latestImageDigest } : {}),
    ...(record.latestImageBuilt ? { latestImageBuilt: record.latestImageBuilt } : {}),
    ...(rebuild ? { rebuild } : {}),
  };
};

async function getSandboxStatusForWorkspace(
  workspaceId: string,
  fresh: boolean,
  paseo: { workspaces: { list: () => Promise<unknown> } },
): Promise<SandboxStatus | null> {
  const dir = await findWorkspaceDir(paseo, workspaceId);
  if (!dir) return null;
  const cached = findSandboxForPath(dir);
  if (cached && getRebuildState(cached.instance)?.status === "running") {
    return toSandboxStatus(cached);
  }
  await refreshSandboxState(fresh);
  const record = findSandboxForPath(dir);
  return record ? toSandboxStatus(record) : null;
}

async function requireWorkspaceSandbox(
  paseo: PluginServerContext["paseo"],
  workspaceId: string,
): Promise<{ dir: string; sandbox: SandboxRecord }> {
  const dir = await findWorkspaceDir(paseo, workspaceId);
  const sandbox = await resolveSandbox(dir);
  if (!dir || !sandbox) throw new Error("Workspace is not backed by a microVM sandbox.");
  if (getRebuildState(sandbox.instance)?.status === "running") {
    throw new Error(`Sandbox '${sandbox.instance}' is currently rebuilding.`);
  }
  return { dir, sandbox };
}

async function reloadSandboxStatus(dir: string, instance: string): Promise<SandboxStatus> {
  await refreshSandboxState(true, true);
  const updated = findSandboxForPath(dir);
  if (!updated) throw new Error(`Sandbox '${instance}' could not be reloaded.`);
  return toSandboxStatus(updated);
}

async function setSandboxPowerForWorkspace(
  workspaceId: string,
  action: "sleep" | "wake",
  paseo: PluginServerContext["paseo"],
): Promise<SandboxStatus> {
  const { dir, sandbox } = await requireWorkspaceSandbox(paseo, workspaceId);
  if (action === "sleep") {
    await runHelper(["stop", sandbox.instance], 25_000);
    stopPortForwardsForInstance(sandbox.instance);
  } else {
    await runHelper(["resume", sandbox.instance], 25_000);
  }
  return reloadSandboxStatus(dir, sandbox.instance);
}

async function setSandboxKeepAliveForWorkspace(
  workspaceId: string,
  keepAlive: boolean,
  paseo: PluginServerContext["paseo"],
): Promise<{ sandbox: SandboxStatus; wakeError?: string }> {
  const { dir, sandbox } = await requireWorkspaceSandbox(paseo, workspaceId);
  if (sandbox.mode === "bot") throw new Error("Bot sandboxes never auto-stop.");
  await runHelper(["keep-alive", sandbox.instance, keepAlive ? "on" : "off"], 10_000);
  let wakeError: string | undefined;
  if (keepAlive && sandbox.state !== "running") {
    try {
      await runHelper(["resume", sandbox.instance], 25_000);
    } catch (err) {
      wakeError = errMsg(err);
    }
  }
  const updated = await reloadSandboxStatus(dir, sandbox.instance);
  return { sandbox: updated, ...(wakeError ? { wakeError } : {}) };
}

// Run rebuild asynchronously so long operations never hit Paseo's 30s plugin RPC timeout.
async function startSandboxRebuildForWorkspace(
  input: { workspaceId: string; memoryGb?: number; lanAllow?: string[]; secrets?: string[]; internet?: InternetPolicy; forgeAccess?: boolean },
  callerPaseo: PluginServerContext["paseo"],
  bgPaseo: PluginServerContext["paseo"],
  isDisposed: () => boolean,
): Promise<SandboxStatus> {
  const { dir, sandbox } = await requireWorkspaceSandbox(callerPaseo, input.workspaceId);

  const helperArgs = ["rebuild", sandbox.instance];
  if (input.memoryGb !== undefined) {
    if (sandbox.mode === "bot") throw new Error("Bot microVM RAM cannot be customized.");
    const gb = parseOptionalMemoryGb(input.memoryGb);
    if (gb !== undefined) helperArgs.push("--memory-gb", String(gb));
  }
  if (input.internet !== undefined) {
    helperArgs.push("--internet", parseOptionalInternet(input.internet));
  }
  if (input.forgeAccess !== undefined) {
    const allowForge = parseOptionalForgeAccess(input.forgeAccess);
    if (!hasDeclaredForge(sandbox)) {
      if (!allowForge) throw new Error("Forge access can only be disabled on declared forge workspaces.");
    } else {
      helperArgs.push("--forge-access", allowForge ? "allow" : "deny");
    }
  }
  if (input.lanAllow !== undefined) {
    if (input.lanAllow.length === 0) {
      helperArgs.push("--clear-lan");
    } else {
      const rules = parseOptionalLanAllow(input.lanAllow);
      helperArgs.push(...rules.flatMap((r) => ["--lan-allow", r]));
    }
  }
  if (input.secrets !== undefined) {
    if (input.secrets.length === 0) {
      helperArgs.push("--clear-secrets");
    } else {
      const secs = parseOptionalSecrets(input.secrets);
      helperArgs.push(...secs.flatMap((s) => ["--secret", s]));
    }
  }

  const startedAt = new Date().toISOString();
  rebuildJobs.set(sandbox.instance, { status: "running", startedAt });
  stopPortForwardsForInstance(sandbox.instance);

  void (async () => {
    const finish = (next: SandboxRebuildState) => {
      if (!isDisposed() && rebuildJobs.get(sandbox.instance)?.startedAt === startedAt) {
        rebuildJobs.set(sandbox.instance, next);
      }
    };
    try {
      await runHelper(helperArgs, 180_000);
      if (isDisposed()) return;
      const state = await refreshSandboxState(true);
      const updated = state[sandbox.projectRoot] ?? findSandboxForPath(dir);
      if (!updated) throw new Error(`Sandbox '${sandbox.instance}' was rebuilt but could not be reloaded.`);
      await bgPaseo.workspaces.ref(input.workspaceId).setMetadata({ "paseo-msb": sandboxMeta(updated) }).catch(() => {});
      finish({ status: "succeeded", startedAt, finishedAt: new Date().toISOString() });
    } catch (err) {
      if (!isDisposed()) await refreshSandboxState(true);
      finish({ status: "failed", startedAt, finishedAt: new Date().toISOString(), error: errMsg(err) });
    }
  })();

  return toSandboxStatus(sandbox);
}

function stopPortForwardById(id: string): boolean {
  const entry = activePortForwards.get(id);
  if (!entry) return false;
  activePortForwards.delete(id);
  try { entry.closeTls?.(); } catch {}
  try { entry.proc.kill("SIGTERM"); } catch {}
  return true;
}

function stopPortForwardsForInstance(instance: string): void {
  for (const [id, entry] of activePortForwards.entries()) {
    if (entry.instance === instance) stopPortForwardById(id);
  }
}

function isPortListening(port: number, loopbackOnly: boolean): boolean | null {
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  const tables: Array<[string, string]> = [
    ["/proc/net/tcp", loopbackOnly ? "(?:0100007F|00000000)" : "[0-9A-F]{8}"],
    ["/proc/net/tcp6", loopbackOnly ? `(?:${IPV6_LOOPBACK_HEX})` : "[0-9A-F]{32}"],
  ];
  let readAny = false;
  for (const [file, addr] of tables) {
    try {
      const table = readFileSync(file, "utf8");
      readAny = true;
      if (new RegExp(`^\\s*\\d+:\\s+${addr}:${hex}\\s+[0-9A-F]+:[0-9A-F]+\\s+0A\\b`, "m").test(table)) return true;
    } catch {}
  }
  return readAny ? false : null;
}

// Bind LAN-side TLS on the same port as the loopback HTTP tunnel (distinct IPv4 binds).
function startForwardTlsProxy(bindHost: string, port: number): Promise<() => void> {
  return new Promise((resolveReady, rejectReady) => {
    let cert: Buffer;
    let key: Buffer;
    try {
      cert = readFileSync(FORWARD_TLS_CERT_FILE);
      key = readFileSync(FORWARD_TLS_KEY_FILE);
    } catch (err) {
      rejectReady(new Error(`Port-forward TLS certificate unreadable: ${errMsg(err)}`));
      return;
    }

    const sockets = new Set<TLSSocket>();
    const server = createTlsServer(
      { cert, key, minVersion: "TLSv1.3", ecdhCurve: FORWARD_TLS_GROUPS, ALPNProtocols: ["http/1.1"], handshakeTimeout: 10_000 },
      (clientSock) => {
        sockets.add(clientSock);
        const upstream = createConnection({ host: SSH_HOST, port });
        const tearDown = () => {
          sockets.delete(clientSock);
          clientSock.destroy();
          upstream.destroy();
        };
        clientSock.on("error", tearDown);
        upstream.on("error", tearDown);
        clientSock.on("close", () => {
          sockets.delete(clientSock);
          upstream.destroy();
        });
        upstream.on("close", (hadError) => {
          if (hadError) clientSock.destroy();
          else if (!clientSock.destroyed) {
            // Let pipe() flush TLS records and close_notify before capping half-open sockets.
            clientSock.setTimeout(5_000, () => clientSock.destroy());
          }
        });
        clientSock.pipe(upstream);
        upstream.pipe(clientSock);
      },
    );
    server.maxConnections = 64;
    server.on("tlsClientError", (err) => {
      console.error(`[paseo-msb] port-forward TLS error on ${bindHost}:${port}: ${err.message}`);
    });

    const close = () => {
      try { server.close(); } catch {}
      for (const s of sockets) { try { s.destroy(); } catch {} }
      sockets.clear();
    };

    let settled = false;
    server.on("error", (err) => {
      close();
      if (!settled) {
        settled = true;
        rejectReady(new Error(`Port-forward TLS listener failed on ${bindHost}:${port}: ${errMsg(err)}`));
      } else {
        console.error(`[paseo-msb] port-forward TLS server error on ${bindHost}:${port}: ${errMsg(err)}`);
      }
    });
    server.listen(port, bindHost, () => {
      if (settled) return;
      settled = true;
      resolveReady(close);
    });
  });
}

async function pickFreeForwardPort(): Promise<number> {
  if (FORWARD_PORT_SPAN <= 0) {
    throw new Error(`HTTP port forwarding is disabled (base=${FORWARD_PORT_BASE}, span=${FORWARD_PORT_SPAN}).`);
  }
  const used = new Set([...activePortForwards.values()].map((p) => p.hostPort));
  for (let p = FORWARD_PORT_BASE; p < FORWARD_PORT_BASE + FORWARD_PORT_SPAN; p++) {
    if (used.has(p) || reservedForwardPorts.has(p)) continue;
    reservedForwardPorts.add(p);
    const listening = isPortListening(p, false);
    if (listening === false || (listening === null && !(await isTcpReachable(p, 120)))) {
      return p;
    }
    reservedForwardPorts.delete(p);
  }
  throw new Error(`No free forward port in ${FORWARD_PORT_BASE}-${FORWARD_PORT_BASE + FORWARD_PORT_SPAN - 1}.`);
}

function extractWorkspaceDir(raw: unknown, workspaceId: string): string | null {
  const match = unwrapList<WorkspaceEntry>(raw, "workspaces")
    .find((w) => (w.id ?? w.workspaceId) === workspaceId);
  const dir = match?.workspaceDirectory ?? match?.directory ?? match?.cwd ?? match?.path;
  return dir ? resolve(dir) : null;
}

async function findWorkspaceDir(paseo: { workspaces: { list: () => Promise<unknown> } }, workspaceId: string): Promise<string | null> {
  try {
    return extractWorkspaceDir(await paseo.workspaces.list(), workspaceId);
  } catch {
    return null;
  }
}

async function startPortForward(
  workspaceId: string,
  guestPort: number,
  paseo: { workspaces: { list: () => Promise<unknown> } },
): Promise<PortForward> {
  for (const existing of activePortForwards.values()) {
    if (existing.workspaceId === workspaceId && existing.guestPort === guestPort && existing.proc.exitCode === null) {
      return toPortForward(existing);
    }
  }
  const sandbox = await resolveSandbox(await findWorkspaceDir(paseo, workspaceId));
  if (!sandbox) throw new Error("Workspace is not backed by an active microVM sandbox.");
  if (!isProjectSandboxMode(sandbox.mode)) throw new Error("Port forwarding is only supported on Worker and Full Access workspaces.");

  const live = await ensureSandboxRunning(sandbox);
  const hostPort = await pickFreeForwardPort();
  let id = "";
  try {
    const proc = spawn(
      "/usr/bin/ssh",
      [
        "-N", "-T", "-F", "/dev/null", "-i", ENDPOINT_KEY,
        "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3",
        "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
        "-L", `127.0.0.1:${hostPort}:127.0.0.1:${guestPort}`, "-p", String(live.port), `root@${SSH_HOST}`,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );

    let stderr = "";
    proc.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 2048) stderr += chunk.toString("utf8"); });

    id = `fwd-${randomBytes(6).toString("hex")}`;
    const externalUrl = FORWARD_TLS_HOST ? `https://${FORWARD_TLS_HOST}:${hostPort}` : undefined;
    const entry: ActivePortForward = {
      id, workspaceId, instance: live.instance, guestPort, hostPort,
      url: `http://127.0.0.1:${hostPort}`,
      ...(externalUrl ? { externalUrl } : {}),
      createdAt: new Date().toISOString(), proc,
    };
    activePortForwards.set(id, entry);
    proc.once("exit", () => {
      try { entry.closeTls?.(); } catch {}
      if (activePortForwards.get(id) === entry) activePortForwards.delete(id);
    });

    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        activePortForwards.delete(id);
        throw new Error(`SSH port forward exited early: ${stderr.trim() || `code ${proc.exitCode}`}`);
      }
      const listening = isPortListening(hostPort, true);
      if (listening === true || (listening === null && (await isTcpReachable(hostPort, 150)))) {
        if (FORWARD_TLS_HOST) {
          try {
            const closeTls = await startForwardTlsProxy(FORWARD_TLS_HOST, hostPort);
            if (proc.exitCode !== null || activePortForwards.get(id) !== entry) {
              closeTls();
              throw new Error("SSH port forward exited while starting TLS listener.");
            }
            entry.closeTls = closeTls;
          } catch (err) {
            stopPortForwardById(id);
            throw err;
          }
        }
        return toPortForward(entry);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    stopPortForwardById(id);
    throw new Error(`Timed out waiting for port forward on 127.0.0.1:${hostPort}.`);
  } finally {
    reservedForwardPorts.delete(hostPort);
  }
}

async function listProjectsSafe(paseo: { projects: { list: () => Promise<unknown> } }): Promise<ProjectEntry[]> {
  try { return unwrapList<ProjectEntry>(await paseo.projects.list(), "projects"); }
  catch { return []; }
}

async function ensureProjectId(
  paseo: { projects: { list: () => Promise<unknown> } },
  sourcePath: string,
  existingProjectId?: string,
): Promise<string | undefined> {
  if (existingProjectId) return existingProjectId;
  const target = resolve(sourcePath);
  const match = (await listProjectsSafe(paseo)).find((p) => {
    const c = projectEntryPath(p);
    return c ? resolve(c) === target : false;
  });
  if (match) return match.projectId ?? match.id;
  try {
    const { stdout } = await execFileAsync(PASEO_BIN, ["project", "create", target, "--json"], { timeout: 10_000 });
    const parsed = JSON.parse(stdout) as ProjectEntry;
    return parsed.projectId ?? parsed.id;
  } catch {
    return undefined;
  }
}

function listSubdirs(dir: string): string[] {
  try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort(); }
  catch { return []; }
}

function listImportedProjectDirs(): Array<{ id: string; forge: string; repo: string; path: string }> {
  const dirs: Array<{ id: string; forge: string; repo: string; path: string }> = [];
  for (const forge of listSubdirs(PROJECTS_ROOT)) {
    for (const owner of listSubdirs(resolve(PROJECTS_ROOT, forge))) {
      for (const name of listSubdirs(resolve(PROJECTS_ROOT, forge, owner))) {
        const path = resolve(PROJECTS_ROOT, forge, owner, name);
        if (existsSync(resolve(path, ".git"))) dirs.push({ id: `${forge}/${owner}/${name}`, forge, repo: `${owner}/${name}`, path });
      }
    }
  }
  return dirs;
}

async function listImportedProjects(paseo?: { projects: { list: () => Promise<unknown> } }) {
  const byPath = new Map<string, string>();
  if (paseo) {
    for (const p of await listProjectsSafe(paseo)) {
      const id = p.projectId ?? p.id;
      const root = projectEntryPath(p);
      if (id && root) byPath.set(resolve(root), id);
    }
  }
  return Promise.all(
    listImportedProjectDirs().map(async (d) => {
      const [fullSha = "", branch = ""] = (await safeHostGit(d.path, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]).catch(() => "")).split("\n");
      const paseoProjectId = byPath.get(d.path);
      return { ...d, ...(paseoProjectId ? { paseoProjectId } : {}), branch: branch.trim(), sha: fullSha.trim().slice(0, 7) };
    }),
  );
}

function resolveImportedProject(project: string): { sourcePath: string } | { error: string } {
  const sourcePath = resolve(PROJECTS_ROOT, project);
  if (isInside(sourcePath, PROJECTS_ROOT) && existsSync(resolve(sourcePath, ".git"))) return { sourcePath };
  const available = listImportedProjectDirs().map((p) => p.id);
  return {
    error: `Imported project '${project}' not found under ${PROJECTS_ROOT}. Available projects: ${available.length ? available.join(", ") : "(none — call devbox_import_project first)"}.`,
  };
}

async function runImport(
  input: { forge?: string; repo?: string; url?: string },
  paseo: { projects: { list: () => Promise<unknown> } },
): Promise<{ path: string; projectId: string | null }> {
  const args = input.url
    ? ["--url", input.url, ...(input.repo ? ["--repo", input.repo] : [])]
    : input.forge && input.repo ? ["--forge", input.forge, "--repo", input.repo] : null;
  if (!args) throw new Error("Provide { url } or { forge, repo }.");
  const { stdout } = await execFileAsync(IMPORT_BIN, args, { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });
  const destPath = stdout.trim().split("\n").pop()?.trim() ?? "";
  invalidateForgesCache();
  return { path: destPath, projectId: (destPath ? await ensureProjectId(paseo, destPath) : undefined) ?? null };
}

async function runSync(project?: string): Promise<SyncResult[]> {
  try {
    const { stdout } = await execFileAsync(IMPORT_BIN, ["--sync", ...(project ? [project] : []), "--json"], { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
    return JSON.parse(stdout || "[]") as SyncResult[];
  } catch (err) {
    const stdout = (err as { stdout?: string } | null)?.stdout?.trim() ?? "";
    if (stdout.startsWith("[")) return JSON.parse(stdout) as SyncResult[];
    throw err;
  }
}

async function runDeleteProject(
  project: string,
  paseo: { projects: { list: () => Promise<unknown> } },
): Promise<{ deleted: string; projectId: string | null }> {
  const target = resolve(PROJECTS_ROOT, project);
  if (!isInside(target, PROJECTS_ROOT)) throw new Error(`Invalid project path: ${project}`);
  // Destroy all project sandboxes first so failures keep the project and mirror intact for retry.
  const [forge, owner, name] = project.split("/");
  const repo = `${owner}/${name}`;
  const liveList = JSON.parse(await runHelper(["ls", "--json"], 10_000)) as Array<{ instance: string; forge: string; repo: string }>;
  const destroyErrors: string[] = [];
  let destroyed = 0;
  for (const rec of liveList) {
    if (rec.forge !== forge || rec.repo !== repo) continue;
    stopPortForwardsForInstance(rec.instance);
    rebuildJobs.delete(rec.instance);
    await runHelper(["destroy", rec.instance], 25_000)
      .then(() => { destroyed += 1; })
      .catch((err) => destroyErrors.push(`${rec.instance}: ${errMsg(err)}`));
  }
  if (destroyed > 0) await refreshSandboxState(true);
  if (destroyErrors.length > 0) throw new Error(`Failed to destroy sandbox(es) before removing project: ${destroyErrors.join("; ")}`);
  const match = (await listProjectsSafe(paseo)).find((p) => {
    const c = projectEntryPath(p);
    return c ? resolve(c) === target : false;
  });
  const projectId = match?.projectId ?? match?.id ?? null;
  if (projectId) await execFileAsync(PASEO_BIN, ["project", "delete", projectId, "--json"], { timeout: 45_000 });
  await execFileAsync(IMPORT_BIN, ["--delete", project], { timeout: 30_000 });
  invalidateForgesCache();
  return { deleted: project, projectId };
}

// Archive Paseo workspaces, destroy microVMs, and remove host dirs for bots deleted from paseo-bots.
const BOTS_RECONCILE_GRACE_MS = 30_000;
let botsReconciling = false;
let botsReconcileQueued = false;
let lastBotsCleanFp: string | null = null;

function botsFingerprint(): string | null {
  if (!BOTS_PLUGIN_SETTINGS_FILE || !BOTS_PLUGIN_HOST_DIR) return null;
  try {
    const st = statSync(BOTS_PLUGIN_SETTINGS_FILE);
    const dirs = existsSync(BOTS_PLUGIN_HOST_DIR) ? readdirSync(BOTS_PLUGIN_HOST_DIR).sort().join(",") : "";
    const bots = Object.values(readState()).filter((r) => r.mode === "bot").map((r) => r.instance).sort().join(",");
    return `${st.mtimeMs}:${st.size}|${dirs}|${bots}`;
  } catch { return null; }
}

function readActivePluginBotIds(): Set<string> | null {
  if (!BOTS_PLUGIN_SETTINGS_FILE) return null;
  try {
    const bots = (JSON.parse(readFileSync(BOTS_PLUGIN_SETTINGS_FILE, "utf8")) as { values?: { bots?: Array<{ id?: unknown }> } })?.values?.bots;
    return Array.isArray(bots) ? new Set(bots.map((b) => b?.id).filter((id): id is string => typeof id === "string" && BOT_NAME_RE.test(id))) : null;
  } catch { return null; }
}

async function reconcileDeletedPluginBots(isDisposed: () => boolean, force = false): Promise<void> {
  if (!BOTS_PLUGIN_ENABLED || !BOTS_PLUGIN_ROOT || !BOTS_PLUGIN_HOST_DIR || isDisposed()) return;
  if (botsReconciling) { botsReconcileQueued = true; return; }
  const fp = botsFingerprint();
  if (!force && fp && fp === lastBotsCleanFp) return;
  botsReconciling = true;
  let allClean = false;
  try {
    const activeIds = readActivePluginBotIds();
    if (!activeIds) return;
    const now = Date.now();
    const isPastGrace = (tsMs: number) => tsMs > 0 && now - tsMs > BOTS_RECONCILE_GRACE_MS;
    const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);

    const liveList = JSON.parse(await runHelper(["ls", "--json"], 10_000)) as Array<{
      instance: string; mode?: string; projectRoot?: string; created?: string; createdAt?: string;
    }>;
    const staleSandboxes = new Map<string, string[]>(), staleWorkspaces = new Map<string, string[]>();
    const protectedBots = new Set<string>(), staleDirs = new Set<string>();

    for (const rec of liveList) {
      const botId = rec.mode === "bot" && rec.projectRoot ? pluginBotIdFromPath(rec.projectRoot) : null;
      if (!botId || activeIds.has(botId)) continue;
      const createdMs = Date.parse(rec.created ?? rec.createdAt ?? "") || 0;
      if (!isPastGrace(createdMs)) protectedBots.add(botId);
      else push(staleSandboxes, botId, rec.instance);
    }

    try {
      for (const entry of readdirSync(BOTS_PLUGIN_HOST_DIR, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || !BOT_NAME_RE.test(entry.name) || activeIds.has(entry.name)) continue;
        const st = lstatSync(resolve(BOTS_PLUGIN_HOST_DIR, entry.name));
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
        if (!isPastGrace(st.mtimeMs)) protectedBots.add(entry.name);
        else staleDirs.add(entry.name);
      }
    } catch {}

    try {
      const { stdout } = await execFileAsync(PASEO_BIN, ["workspace", "ls", "--background", "--json"], { timeout: 10_000 });
      for (const ws of unwrapList<WorkspaceEntry>(JSON.parse(stdout || "[]"), "workspaces")) {
        const wsId = ws.workspaceId ?? ws.id, cwd = ws.cwd ?? ws.workspaceDirectory ?? ws.directory ?? ws.path;
        const botId = cwd ? pluginBotIdFromPath(cwd) : null;
        if (wsId && botId && !activeIds.has(botId) && !protectedBots.has(botId)) push(staleWorkspaces, botId, wsId);
      }
    } catch (err) {
      console.error("[paseo-msb] deferring deleted bot cleanup (failed to list Paseo workspaces):", errMsg(err));
      return;
    }

    const botIds = new Set([...staleSandboxes.keys(), ...staleWorkspaces.keys(), ...staleDirs].filter((id) => !protectedBots.has(id)));
    if (isDisposed()) return;
    if (botIds.size === 0) {
      allClean = protectedBots.size === 0;
      return;
    }

    let destroyedAny = false;
    let anyFailed = false;
    for (const botId of botIds) {
      if (isDisposed()) break;
      let ok = true;
      for (const wsId of staleWorkspaces.get(botId) ?? []) {
        if (isDisposed()) break;
        try { await execFileAsync(PASEO_BIN, ["workspace", "archive", wsId], { timeout: 30_000 }); }
        catch (err) { ok = false; anyFailed = true; console.error(`[paseo-msb] failed to archive deleted bot workspace ${wsId} (${botId}):`, errMsg(err)); }
      }
      if (!ok || isDisposed()) continue;

      for (const instance of staleSandboxes.get(botId) ?? []) {
        if (isDisposed()) break;
        stopPortForwardsForInstance(instance);
        rebuildJobs.delete(instance);
        try { await runHelper(["destroy", instance], 25_000); destroyedAny = true; }
        catch (err) { ok = false; anyFailed = true; console.error(`[paseo-msb] failed to destroy deleted bot sandbox ${instance} (${botId}):`, errMsg(err)); }
      }
      if (!ok || isDisposed()) continue;

      const botDir = resolve(BOTS_PLUGIN_HOST_DIR, botId);
      if (dirname(botDir) === BOTS_PLUGIN_HOST_DIR) {
        try {
          const st = lstatSync(botDir);
          if (st.isDirectory() && !st.isSymbolicLink()) await rm(botDir, { recursive: true, force: true });
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") { ok = false; anyFailed = true; console.error(`[paseo-msb] failed to remove deleted bot dir ${botDir}:`, errMsg(err)); }
        }
      }
      if (ok) console.log(`[paseo-msb] cleaned deleted plugin bot ${botId}`);
    }
    if (destroyedAny && !isDisposed()) await refreshSandboxState(true);
    allClean = !anyFailed && protectedBots.size === 0;
  } catch (err) {
    console.error("[paseo-msb] deleted bot reconciliation failed:", errMsg(err));
  } finally {
    lastBotsCleanFp = allClean ? botsFingerprint() : null;
    botsReconciling = false;
    if (botsReconcileQueued && !isDisposed()) { botsReconcileQueued = false; void reconcileDeletedPluginBots(isDisposed, true); }
  }
}

async function createWorkerWorkspace(
  paseo: { workspaces: { create: (opts: Parameters<PluginServerContext["paseo"]["workspaces"]["create"]>[0]) => ReturnType<PluginServerContext["paseo"]["workspaces"]["create"]> } },
  sourcePath: string,
  input: { branch?: string; baseBranch?: string; title?: string; memoryGb?: number; internet?: InternetPolicy; forgeAccess?: boolean },
  lanAllow: string[] = [],
  secrets: string[] = [],
) {
  const ws = await paseo.workspaces.create({
    source: {
      kind: "worktree",
      cwd: sourcePath,
      ...(input.branch ? { branchName: input.branch } : {}),
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
    },
    ...(input.title ? { title: input.title } : {}),
    metadata: {
      "paseo-msb.profile": "worker",
      ...(input.memoryGb !== undefined ? { "paseo-msb.memoryGb": input.memoryGb } : {}),
      ...(input.internet && input.internet !== "allow" ? { "paseo-msb.internet": input.internet } : {}),
      ...(input.forgeAccess === false ? { "paseo-msb.forgeAccess": false } : {}),
      ...(lanAllow.length ? { "paseo-msb.lanAllow": lanAllow } : {}),
      ...(secrets.length ? { "paseo-msb.secrets": secrets } : {}),
    },
  });
  const meta = (ws.metadata?.["paseo-msb"] as { instance?: string; branch?: string; repo?: string; memoryMb?: number; lanAllow?: string[]; secrets?: string[]; internet?: InternetPolicy; forgeAccess?: boolean } | undefined) ?? {};
  return {
    workspaceId: ws.id,
    projectId: ws.projectId,
    directory: ws.directory,
    title: ws.name,
    mode: "worker" as const,
    instance: meta.instance ?? null,
    branch: meta.branch ?? input.branch ?? null,
    repo: meta.repo ?? null,
    ...(meta.memoryMb ? { memoryMb: meta.memoryMb } : {}),
    ...(meta.internet && meta.internet !== "allow" ? { internet: meta.internet } : {}),
    ...(meta.forgeAccess === false ? { forgeAccess: false } : {}),
    ...(meta.lanAllow?.length ? { lanAllow: meta.lanAllow } : {}),
    ...(meta.secrets?.length ? { secrets: meta.secrets } : {}),
  };
}

const importProjectTool = defineAgentTool({
  name: "devbox_import_project",
  title: "Import Devbox Project",
  description: `Import a declared forge repo (forge + repo) or public HTTPS repo (url) into ${PROJECTS_ROOT}/<forge>/<owner>/<name> and register it in Paseo.`,
  input: z.object({
    forge: z.string().regex(FORGE_RE).optional(),
    repo: z.string().regex(REPO_RE).optional(),
    url: z.string().regex(HTTPS_URL_RE).optional(),
  }),
  async execute(input, { paseo }) {
    try {
      const { path, projectId } = await runImport(input, paseo);
      return { text: `Imported project at ${path}${projectId ? ` (projectId=${projectId})` : ""}.`, structuredContent: { path, projectId } };
    } catch (err) {
      return { isError: true, text: `devbox-import failed: ${errMsg(err)}` };
    }
  },
});

const syncProjectsTool = defineAgentTool({
  name: "devbox_sync_projects",
  title: "Sync Devbox Projects",
  description: "Refresh read-only /projects mirrors from their forge (pass { project: 'forge/owner/name' } for one repo, or {} for all).",
  input: z.object({ project: z.string().regex(PROJECT_ID_RE).optional() }),
  async execute(input) {
    try {
      const results = await runSync(input.project);
      const text = results.length
        ? results.map((r) => (r.ok ? `${r.project}: ok (${r.sha ?? ""})` : `${r.project}: ERROR ${r.error ?? "failed"}`)).join("\n")
        : "No imported projects found.";
      return { isError: results.some((r) => !r.ok), text, structuredContent: { results } };
    } catch (err) {
      return { isError: true, text: `devbox-sync failed: ${errMsg(err)}` };
    }
  },
});

const listSecretsTool = defineAgentTool({
  name: "devbox_list_secrets",
  title: "List Devbox Custom API Secrets",
  description: "List host-managed custom API secrets available to attach to a new Worker workspace via devbox_create_workspace({ secrets, reason }). Returns metadata only (names, env var names, allowed hosts/ports, descriptions); secret values are never exposed.",
  input: z.object({}),
  async execute() {
    try {
      const secrets = await listSecrets();
      if (secrets.length === 0) {
        return { text: "No custom API secrets are configured on this Devbox.", structuredContent: { secrets: [] } };
      }
      const lines = secrets.map((s) => {
        const endpoint = formatSecretEndpoint(s.hosts, s.port);
        return `- ${s.name}: env=${s.env}, hosts=${endpoint}${s.description ? ` — ${s.description}` : ""}`;
      });
      return {
        text: `Available custom API secrets (pass names in devbox_create_workspace({ secrets, reason }) for operator approval):\n${lines.join("\n")}`,
        structuredContent: {
          secrets: secrets.map(({ name, env, hosts, port, description }) => ({ name, env, hosts, port, description })),
        },
      };
    } catch (err) {
      return { isError: true, text: `devbox_list_secrets failed: ${errMsg(err)}` };
    }
  },
});

const WORKER_MEMORY_OPTIONS = WORKER_MEMORY_PRESETS_GB.map((gb) => `${gb}G`) as [string, ...string[]];
const HIGHER_MEMORY_LABELS = WORKER_MEMORY_PRESETS_GB.slice(1).map((gb) => `'${gb}G'`);

const INTERNET_RANK: Record<InternetPolicy, number> = { deny: 0, inference: 1, allow: 2 };

function makeCreateWorkspaceTool(parentInternet: InternetPolicy, parentForgeAccess: boolean) {
  return defineAgentTool({
  name: "devbox_create_workspace",
  title: "Create Devbox MicroVM Workspace",
  description: LAN_ENABLED
    ? "Create an isolated Worker microVM workspace (standalone git clone + Docker, no Paseo control) for an imported project ('forge/owner/name'). Omit lanAllow and secrets for standard workspaces (auto-approved). Pass lanAllow and/or secrets + reason directly whenever a task needs RFC1918 LAN egress or custom API secrets (call devbox_list_secrets first to discover secret names; do not ask in chat first — the UI prompts the operator to confirm or adjust)."
    : "Create an isolated Worker microVM workspace without LAN access (standalone git clone + Docker, no Paseo control) for an imported project ('forge/owner/name'). Omit secrets for standard workspaces (auto-approved). Pass secrets + reason when a task needs host-managed custom API secrets (call devbox_list_secrets first; the UI prompts the operator to approve).",
  input: z.object({
    project: z.string().regex(PROJECT_ID_RE).describe("Imported project id matching /projects/<forge>/<owner>/<name> (e.g. 'forgejo/Owner/repo')."),
    branch: z.string().trim().min(1).max(120).optional().describe("New Git branch name for this workspace."),
    baseBranch: z.string().trim().min(1).max(120).optional().describe("Base branch, tag, or commit ref from the mirrored repo."),
    title: z.string().trim().min(1).max(120).optional().describe("Optional workspace title in Paseo."),
    ...(HIGHER_MEMORY_LABELS.length > 0
      ? {
          memory: z
            .enum(WORKER_MEMORY_OPTIONS)
            .optional()
            .describe(`Optional microVM RAM limit (default '${WORKER_MEMORY_DEFAULT_GB}G'). Only select ${HIGHER_MEMORY_LABELS.join(" / ")} for memory-heavy builds, monorepos, or Docker Compose stacks.`),
        }
      : {}),
    lanAllow: z
      .array(z.string().trim().min(1)).max(16).optional()
      .describe("Optional RFC1918 LAN allow rules (omit or [] for no LAN): 'private' or IP/CIDR, optionally with ':icmp' / ':icmpv4' / ':tcp' / ':udp' or ':(tcp|udp):<port[-port]>'. Triggers operator approval when non-empty."),
    secrets: z
      .array(z.string().trim().min(1)).max(MAX_WORKSPACE_SECRETS).optional()
      .describe("Optional custom API secret names from devbox_list_secrets (injected via msb --secret outside the microVM; auto-opens HTTPS egress to each secret's hosts:port). Always triggers operator approval when non-empty."),
    internet: z
      .enum(["allow", "inference", "deny"]).optional()
      .describe("Optional Internet egress policy (defaults to this workspace's policy and cannot exceed it). 'inference' blocks public internet while keeping AI inference endpoints allowed; 'deny' blocks all internet & cloud agents (local host:4000 inference only)."),
    forgeAccess: z
      .boolean().optional()
      .describe("Optional forge access on declared forge repos (defaults to this workspace's policy and cannot be enabled when blocked here). Set false to block git-broker and forge API inside the microVM after cloning."),
    reason: z.string().trim().min(3).max(400).optional().describe("Short explanation of why LAN access and/or custom API secrets are needed (required when lanAllow or secrets is non-empty; displayed to the operator)."),
  }),
  async execute(input, { agent, paseo, notifications, signal }) {
    const resolved = resolveImportedProject(input.project);
    if ("error" in resolved) return { isError: true, text: resolved.error };
    const effectiveInternet: InternetPolicy = input.internet ?? parentInternet;
    if (INTERNET_RANK[effectiveInternet] > INTERNET_RANK[parentInternet]) {
      return {
        isError: true,
        text: `Refused internet='${effectiveInternet}': child Workers cannot exceed this workspace's internet policy ('${parentInternet}').`,
      };
    }
    const effectiveForgeAccess = input.forgeAccess ?? parentForgeAccess;
    if (effectiveForgeAccess && !parentForgeAccess) {
      return {
        isError: true,
        text: "Refused forgeAccess=true: child Workers cannot enable forge access when this workspace has Forge: Deny.",
      };
    }
    const rawMem = (input as { memory?: string }).memory;
    const memoryGb = rawMem ? Number.parseInt(rawMem, 10) : undefined;
    const createOpts = {
      branch: input.branch, baseBranch: input.baseBranch, title: input.title,
      memoryGb, internet: effectiveInternet, forgeAccess: effectiveForgeAccess,
    };

    const proposedRules = input.lanAllow ? normalizeLanRules(input.lanAllow) : [];
    if (proposedRules.length > 0) {
      if (!LAN_ENABLED) return { isError: true, text: "LAN access is disabled by host policy (devbox_workspace_lan_enabled: false)." };
      const ruleErr = validateLanRules(proposedRules);
      if (ruleErr) return { isError: true, text: `Invalid lanAllow: ${ruleErr}` };
    }

    let proposedSecrets: ApprovalSecretPreview[] = [];
    if (input.secrets?.length) {
      let requestedNames: string[];
      try { requestedNames = parseOptionalSecrets(input.secrets); }
      catch (err) { return { isError: true, text: errMsg(err) }; }
      if (requestedNames.length > 0) {
        let catalog: SecretMetadata[];
        try { catalog = await listSecrets(); }
        catch (err) { return { isError: true, text: `Failed to load available secrets: ${errMsg(err)}` }; }
        const byName = new Map(catalog.map((s) => [s.name, s]));
        const seenEnvs = new Map<string, string>();
        for (const name of requestedNames) {
          const entry = byName.get(name);
          if (!entry) return { isError: true, text: `Unknown secret '${name}'. Call devbox_list_secrets to list configured secrets.` };
          const dup = seenEnvs.get(entry.env);
          if (dup) return { isError: true, text: `Secrets '${dup}' and '${name}' both map to env variable '${entry.env}'.` };
          seenEnvs.set(entry.env, name);
          proposedSecrets.push({
            name: entry.name,
            env: entry.env,
            hosts: entry.hosts,
            port: entry.port,
            description: entry.description,
          });
        }
      }
    }

    let approvedLan: string[] | undefined;
    let approvedSecrets: string[] | undefined;
    if (proposedRules.length > 0 || proposedSecrets.length > 0) {
      const reason = input.reason?.trim() ?? "";
      if (reason.length < 3) {
        return { isError: true, text: "A short 'reason' (min 3 characters) is required when requesting lanAllow or secrets." };
      }

      const reqId = `req-${randomBytes(6).toString("hex")}`;
      const decision = await new Promise<{ approved: boolean; lanAllow?: string[]; secrets?: string[]; reason?: string }>((resolveDecision) => {
        let settled = false;
        const finish = (res: { approved: boolean; lanAllow?: string[]; secrets?: string[]; reason?: string }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          pendingApprovalRequests.delete(reqId);
          resolveDecision(res);
        };
        const onAbort = () => finish({ approved: false, reason: "Request cancelled." });
        const timer = setTimeout(() => finish({ approved: false, reason: "Approval timed out after 30 minutes." }), LAN_APPROVAL_TIMEOUT_MS);

        pendingApprovalRequests.set(reqId, {
          id: reqId, agentId: agent.id, project: input.project, branch: input.branch,
          baseBranch: input.baseBranch, title: input.title, ...(memoryGb ? { memoryGb } : {}),
          ...(effectiveInternet !== "allow" ? { internet: effectiveInternet } : {}),
          ...(effectiveForgeAccess === false ? { forgeAccess: false } : {}),
          reason, proposedLanAllow: proposedRules, proposedSecrets,
          createdAt: new Date().toISOString(), resolve: finish,
        });

        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener("abort", onAbort, { once: true });
        const notifTitle = proposedRules.length > 0 && proposedSecrets.length > 0
          ? "Workspace access approval needed"
          : proposedSecrets.length > 0
            ? "API secrets approval needed"
            : "LAN workspace approval needed";
        void notifications.send({
          title: notifTitle,
          body: `${input.project}: ${reason}`,
          key: reqId,
          open: { type: "agent", agentId: agent.id },
        }).catch(() => {});
      });

      if (!decision.approved) {
        const denyReason = decision.reason ?? "denied by operator";
        return { isError: true, text: `Workspace request rejected: ${denyReason}.`, structuredContent: { approved: false, reason: denyReason } };
      }
      if (proposedRules.length > 0 && !decision.lanAllow?.length) {
        return { isError: true, text: "Workspace request rejected: no LAN rules approved.", structuredContent: { approved: false, reason: "No LAN rules approved." } };
      }
      if (proposedSecrets.length > 0 && !decision.secrets?.length) {
        return { isError: true, text: "Workspace request rejected: no secrets approved.", structuredContent: { approved: false, reason: "No secrets approved." } };
      }
      approvedLan = decision.lanAllow?.length ? decision.lanAllow : undefined;
      approvedSecrets = decision.secrets?.length ? decision.secrets : undefined;
    }

    try {
      const result = await createWorkerWorkspace(paseo, resolved.sourcePath, createOpts, approvedLan ?? [], approvedSecrets ?? []);
      const effectiveLan = approvedLan ? (result.lanAllow ?? approvedLan) : undefined;
      const effectiveSecs = approvedSecrets ? (result.secrets ?? approvedSecrets) : undefined;
      const prefix = effectiveLan || effectiveSecs ? "Approved and created worker" : "Created isolated worker";
      const lanPart = effectiveLan ? `, lanAllow=${effectiveLan.join(", ")}` : "";
      const secPart = effectiveSecs ? `, secrets=${effectiveSecs.join(", ")}` : "";
      const netPart = result.internet ? `, internet=${result.internet}` : "";
      const forgePart = result.forgeAccess === false ? ", forgeAccess=deny" : "";
      return {
        text: `${prefix} microVM workspace ${result.workspaceId} (branch=${result.branch ?? "auto"}, ram=${formatMemGb(result.memoryMb)}${netPart}${forgePart}${lanPart}${secPart}, directory=${result.directory ?? "?"}). Launch an agent inside it with create_agent({ workspaceId: "${result.workspaceId}", title: "...", provider: "${getWorkerModelHints().defaultProvider}", initialPrompt: "..." }).`,
        structuredContent: {
          ...result,
          ...(effectiveLan ? { lanAllow: effectiveLan } : {}),
          ...(effectiveSecs ? { secrets: effectiveSecs } : {}),
        },
      };
    } catch (err) {
      return { isError: true, text: `devbox_create_workspace failed: ${errMsg(err)}` };
    }
  },
  });
}

async function createAndRecordSandbox(
  helperArgs: string[],
  defaults: { instance: string; mode: SandboxMode; forge: string; repo: string; url?: string; branch: string; lanAllow: string[]; secrets: string[]; internet: InternetPolicy; forgeAccess: boolean },
): Promise<SandboxRecord> {
  const created = JSON.parse(await runHelper(helperArgs, 28_000)) as {
    instance?: string; mode?: SandboxMode; url?: string; memoryMb?: number; lanAllow?: string[]; secrets?: string[];
    internet?: InternetPolicy; forgeAccess?: boolean;
    imageKey?: string; imageDigest?: string; imageBuilt?: string; specHash?: string;
    projectRoot: string; sessionsDir?: string; connection: { port: number };
  };
  const projectRoot = resolve(created.projectRoot);
  const url = created.url || defaults.url;
  const effectiveLan = created.lanAllow?.length ? created.lanAllow : defaults.lanAllow;
  const effectiveSecrets = created.secrets?.length ? created.secrets : defaults.secrets;
  const effectiveInternet = created.internet ?? defaults.internet;
  const effectiveForgeAccess = created.forgeAccess !== undefined ? created.forgeAccess : defaults.forgeAccess;
  const record: SandboxRecord = {
    instance: created.instance ?? defaults.instance,
    mode: created.mode ?? defaults.mode,
    port: created.connection.port,
    projectRoot,
    sessionsDir: created.sessionsDir ?? `${dirname(projectRoot)}/.devbox/sessions`,
    forge: defaults.forge,
    repo: defaults.repo,
    ...(url ? { url } : {}),
    branch: defaults.branch,
    ...(created.memoryMb ? { memoryMb: created.memoryMb } : {}),
    ...(effectiveLan.length ? { lanAllow: effectiveLan } : {}),
    ...(effectiveSecrets.length ? { secrets: effectiveSecrets } : {}),
    ...(effectiveInternet !== "allow" ? { internet: effectiveInternet } : {}),
    ...(effectiveForgeAccess === false ? { forgeAccess: false } : {}),
    ...(created.imageKey ? { imageKey: created.imageKey } : {}),
    ...(created.imageDigest ? { imageDigest: created.imageDigest } : {}),
    ...(created.imageBuilt ? { imageBuilt: created.imageBuilt } : {}),
    ...(created.specHash ? { specHash: created.specHash } : {}),
    recipeOutdated: false,
    configOutdated: false,
    nightlyOutdated: false,
    state: "running",
    createdAt: new Date().toISOString(),
  };
  writeState({ ...readState(), [record.projectRoot]: record });
  invalidateForgesCache();
  return record;
}

export default function contribute(server: PluginServerContext) {
  let disposed = false;
  const isDisposed = () => disposed;
  void refreshSandboxState();

  server.handle(listProjectsRpc, async (_input, { paseo }) => ({
    forges: (await listForgeCredentials()).map((f) => f.name),
    projects: await listImportedProjects(paseo),
  }));
  server.handle(importProjectRpc, async (input, { paseo }) => runImport(input, paseo));
  server.handle(syncProjectsRpc, async (input) => ({ results: await runSync(input.project) }));
  server.handle(deleteProjectRpc, async (input, { paseo }) => runDeleteProject(input.project, paseo));
  server.handle(listSecretsRpc, async () => ({ secrets: await listSecrets() }));
  server.handle(upsertSecretRpc, async (input) => upsertSecret(input));
  server.handle(deleteSecretRpc, async (input) => deleteSecret(input.name));
  server.handle(listForgeCredentialsRpc, async () => ({ forges: await listForgeCredentials(true) }));
  server.handle(addForgeRpc, async (input) => addForge(input));
  server.handle(deleteForgeRpc, async (input) => deleteForge(input.forge));
  server.handle(scanForgeHostKeyRpc, async (input) => scanForgeHostKey(input.host, input.port));
  server.handle(updateForgeTokenRpc, async (input) => updateForgeToken(input.forge, input.token));
  server.handle(deleteForgeTokenRpc, async (input) => deleteForgeToken(input.forge));
  server.handle(updateForgeSshKeyRpc, async (input) => updateForgeSshKey(input.forge, input.privateKey));
  server.handle(generateForgeSshKeyRpc, async (input) => generateForgeSshKey(input.forge));
  server.handle(listWorkspaceApprovalsRpc, async (input) => ({
    requests: [...pendingApprovalRequests.values()]
      .filter((req) => !input.agentId || req.agentId === input.agentId)
      .map(({ resolve: _drop, ...pub }) => pub),
  }));
  server.handle(resolveWorkspaceApprovalRpc, async (input) => {
    const req = pendingApprovalRequests.get(input.id);
    if (!req) throw new Error("Workspace approval request is no longer pending.");
    if (!input.approved) {
      req.resolve({ approved: false, reason: "Denied by operator." });
      return { ok: true };
    }
    let finalLan: string[] | undefined;
    if (req.proposedLanAllow.length > 0) {
      if (!LAN_ENABLED) throw new Error("LAN workspaces are disabled by host policy.");
      finalLan = normalizeLanRules(input.lanAllow?.length ? input.lanAllow : req.proposedLanAllow);
      const err = validateLanRules(finalLan);
      if (err) throw new Error(err);
    }
    let finalSecrets: string[] | undefined;
    if (req.proposedSecrets.length > 0) {
      const proposedByName = new Map(req.proposedSecrets.map((s) => [s.name, s]));
      const chosen = input.secrets !== undefined ? parseOptionalSecrets(input.secrets) : req.proposedSecrets.map((s) => s.name);
      if (chosen.length === 0) throw new Error("Select at least one secret to approve (or Deny the request).");
      const liveByName = new Map((await listSecrets()).map((s) => [s.name, s]));
      const seenEnvs = new Set<string>();
      for (const name of chosen) {
        const item = proposedByName.get(name);
        if (!item) throw new Error(`Secret '${name}' was not part of this approval request.`);
        const live = liveByName.get(name);
        const sameSpec = Boolean(
          live
          && live.env === item.env
          && live.port === item.port
          && live.hosts.length === item.hosts.length
          && live.hosts.every((h, i) => h === item.hosts[i]),
        );
        if (!sameSpec) throw new Error(`Secret '${name}' changed or was deleted since this request was created; deny and retry.`);
        if (seenEnvs.has(item.env)) throw new Error(`Duplicate env variable '${item.env}' in approved secrets.`);
        seenEnvs.add(item.env);
      }
      finalSecrets = chosen;
    }
    req.resolve({ approved: true, ...(finalLan ? { lanAllow: finalLan } : {}), ...(finalSecrets ? { secrets: finalSecrets } : {}) });
    return { ok: true, ...(finalLan ? { lanAllow: finalLan } : {}), ...(finalSecrets ? { secrets: finalSecrets } : {}) };
  });
  server.handle(listPortsRpc, async (input) => ({
    forwards: [...activePortForwards.values()]
      .filter((p) => p.proc.exitCode === null && (!input.workspaceId || p.workspaceId === input.workspaceId))
      .map(toPortForward),
  }));
  server.handle(startPortForwardRpc, async (input, { paseo }) => ({ forward: await startPortForward(input.workspaceId, input.guestPort, paseo) }));
  server.handle(stopPortForwardRpc, async (input) => ({ stopped: stopPortForwardById(input.id) }));
  server.handle(getSandboxStatusRpc, async (input, { paseo }) => ({
    sandbox: await getSandboxStatusForWorkspace(input.workspaceId, Boolean(input.fresh), paseo),
  }));
  server.handle(rebuildSandboxRpc, async (input, { paseo }) => ({
    sandbox: await startSandboxRebuildForWorkspace(input, paseo, server.paseo, isDisposed),
  }));
  server.handle(setSandboxPowerRpc, async (input, { paseo }) => ({
    sandbox: await setSandboxPowerForWorkspace(input.workspaceId, input.action, paseo),
  }));
  server.handle(setSandboxKeepAliveRpc, async (input, { paseo }) =>
    setSandboxKeepAliveForWorkspace(input.workspaceId, input.keepAlive, paseo));

  const disposers: Array<() => void> = [

    server.addHook("workspace.create.before", async ({ request }, { paseo }) => {
      let sourcePath: string | null = null;
      let projectId: string | undefined;
      let requestedBranch: string | undefined;
      let requestedRef: string | undefined;

      if (request.source.kind === "managed_directory") {
        const rawProfile = request.metadata?.["paseo-msb.profile"];
        if (rawProfile !== undefined && rawProfile !== null && rawProfile !== "worker" && rawProfile !== "full") {
          throw new Error("[paseo-msb] Refused unsupported profile for a projectless workspace.");
        }
        const mode: "worker" | "full" = rawProfile === "full" ? "full" : "worker";
        const memoryGb = parseOptionalMemoryGb(request.metadata?.["paseo-msb.memoryGb"]);
        const lanAllow = parseOptionalLanAllow(request.metadata?.["paseo-msb.lanAllow"]);
        const secrets = parseOptionalSecrets(request.metadata?.["paseo-msb.secrets"]);
        const internet = parseOptionalInternet(request.metadata?.["paseo-msb.internet"]);
        const instance = makeInstanceSlug(mode, lanAllow.length > 0);
        const record = await createAndRecordSandbox(
          [
            "create", "--mode", mode, "--scratch", "--instance", instance,
            ...memoryCliArgs(memoryGb),
            ...(internet !== "allow" ? ["--internet", internet] : []),
            ...lanAllow.flatMap((r) => ["--lan-allow", r]),
            ...secrets.flatMap((s) => ["--secret", s]),
          ],
          { instance, mode, forge: "none", repo: "_scratch/ws", branch: "scratch", lanAllow, secrets, internet, forgeAccess: true },
        );
        // Path lies under ~/.paseo/workspaces -> _scratch so Paseo keeps projectId=null without managing host rm.
        return {
          ...request,
          source: { kind: "directory" as const, path: record.projectRoot },
          metadata: { ...(request.metadata ?? {}), "paseo-msb": sandboxMeta(record) },
        };
      }
      if (request.source.kind === "directory") {
        sourcePath = resolve(request.source.path);
        projectId = request.source.projectId;
        const existing = await resolveSandbox(sourcePath);
        if (existing) {
          return {
            ...request,
            source: { ...request.source, path: existing.projectRoot },
            metadata: { ...(request.metadata ?? {}), "paseo-msb": sandboxMeta(existing) },
          };
        }
      } else if (request.source.kind === "worktree") {
        projectId = request.source.projectId;
        // `branchName` names a NEW branch; a checkout keeps the branch it selected.
        requestedBranch =
          request.source.action === "checkout"
            ? branchNameFromRef(request.source.refName) ?? request.source.worktreeSlug
            : request.source.branchName ?? request.source.worktreeSlug;
        requestedRef = request.source.refName ?? request.source.baseBranch;
        if (request.source.cwd) {
          sourcePath = resolve(request.source.cwd);
        } else if (projectId) {
          const match = (await listProjectsSafe(paseo)).find((p) => (p.projectId ?? p.id) === projectId);
          const matchPath = match ? projectEntryPath(match) : undefined;
          sourcePath = matchPath ? resolve(matchPath) : null;
        }
      } else {
        throw new Error("[paseo-msb] Refused unsupported workspace source kind: host workspaces are disabled.");
      }
      if (!sourcePath) throw new Error("[paseo-msb] Refused workspace creation: missing source project path.");

      const parentSandbox = await resolveSandbox(sourcePath);
      const pluginBotName = request.source.kind === "directory" ? botsPluginName(sourcePath) : null;
      const botsPluginDir = pluginBotName !== null;
      const nativeBotDir = Boolean(BOT_ROOT) && isInside(sourcePath, BOT_ROOT!);
      const rawProfile = request.metadata?.["paseo-msb.profile"];
      const effectiveMode: SandboxMode =
        botsPluginDir ? "bot"
          : rawProfile === "bot" || rawProfile === "worker" || rawProfile === "full" ? rawProfile
            : nativeBotDir || parentSandbox?.mode === "bot" ? "bot"
              : isInside(sourcePath, PROJECTS_ROOT) || isProjectSandboxMode(parentSandbox?.mode) ? "worker"
                : (() => {
                    const allowed = [PROJECTS_ROOT, ...(BOT_ROOT ? [BOT_ROOT] : []), ...(BOTS_PLUGIN_ROOT ? [BOTS_PLUGIN_ROOT] : [])].join(" or ");
                    throw new Error(`[paseo-msb] Refused workspace creation for '${sourcePath}': must be under ${allowed}.`);
                  })();

      if (isProjectSandboxMode(effectiveMode) && !isInside(sourcePath, PROJECTS_ROOT) && !isProjectSandboxMode(parentSandbox?.mode)) {
        throw new Error(`[paseo-msb] Refused ${effectiveMode === "full" ? "Full Access" : "Worker"} microVM for '${sourcePath}': must be under ${PROJECTS_ROOT}.`);
      }
      if (effectiveMode === "bot" && !botsPluginDir && !nativeBotDir && !isInside(sourcePath, PROJECTS_ROOT) && !parentSandbox) {
        throw new Error(`[paseo-msb] Refused Bot microVM for '${sourcePath}': must be under an enabled bot root or ${PROJECTS_ROOT}.`);
      }

      const memoryGb = effectiveMode === "bot" ? undefined : parseOptionalMemoryGb(request.metadata?.["paseo-msb.memoryGb"]);
      const lanAllow = parseOptionalLanAllow(request.metadata?.["paseo-msb.lanAllow"]);
      const secrets = parseOptionalSecrets(request.metadata?.["paseo-msb.secrets"]);
      const internet = parseOptionalInternet(request.metadata?.["paseo-msb.internet"]);
      const requestedForgeAccess = parseOptionalForgeAccess(request.metadata?.["paseo-msb.forgeAccess"]);

      if (!parentSandbox) projectId = await ensureProjectId(paseo, sourcePath, projectId);
      const instance = makeInstanceSlug(effectiveMode, lanAllow.length > 0);

      let helperArgs: string[];
      let recordForge: string, recordRepo: string, recordBranch: string, recordUrl = "";
      let effectiveForgeAccess = true;

      if (effectiveMode === "bot") {
        recordForge = "none";
        recordRepo = `_bot/${sanitizeSlug(pluginBotName ?? basename(sourcePath), "bot")}`;
        recordBranch = sanitizeBranch(requestedBranch ?? request.title, `bot-${instance}`);
        helperArgs = [
          "create", "--mode", "bot", "--repo", recordRepo, "--branch", recordBranch, "--instance", instance,
          ...(internet !== "allow" ? ["--internet", internet] : []),
          ...(pluginBotName ? ["--bot-name", pluginBotName] : []),
          ...lanAllow.flatMap((r) => ["--lan-allow", r]),
          ...secrets.flatMap((s) => ["--secret", s]),
        ];
      } else {
        let parsedOrigin: { forge: string; repo?: string; url?: string; label: string };
        let sha = "";

        if (isProjectSandboxMode(parentSandbox?.mode) && parentSandbox) {
          if (parentSandbox.forge === "public") {
            if (!parentSandbox.url) throw new Error(`[paseo-msb] Missing recorded URL for public sandbox '${parentSandbox.instance}'.`);
            parsedOrigin = { forge: "public", url: parentSandbox.url, label: parentSandbox.repo };
          } else {
            parsedOrigin = { forge: parentSandbox.forge, repo: parentSandbox.repo, label: parentSandbox.repo };
          }
        } else {
          const realSource = realOrResolve(sourcePath), realProjectsRoot = realOrResolve(PROJECTS_ROOT);
          const relProject = realSource.startsWith(`${realProjectsRoot}/`) ? realSource.slice(realProjectsRoot.length + 1) : "";
          if (!PROJECT_ID_RE.test(relProject)) throw new Error(`[paseo-msb] Project microVM source '${sourcePath}' must match ${PROJECTS_ROOT}/<forge>/<owner>/<name>.`);
          if (!existsSync(resolve(realSource, ".git"))) throw new Error(`[paseo-msb] Project microVM profile requires a Git repository in ${realSource}.`);
          const [projectForgeDir, expectedOwner, expectedName] = relProject.split("/");
          const allowedForges = projectForgeDir === "public" ? [] : (await listForgeCredentials()).filter((f) => f.name === projectForgeDir);
          parsedOrigin = parseRepoOrigin(await safeHostGit(realSource, ["remote", "get-url", "origin"]), allowedForges);
          if (parsedOrigin.repo && parsedOrigin.repo !== `${expectedOwner}/${expectedName}`) {
            throw new Error(`[paseo-msb] Origin repo '${parsedOrigin.repo}' does not match project path '${expectedOwner}/${expectedName}'.`);
          }
          if (request.source.kind === "directory") {
            const currentBranch = await safeHostGit(realSource, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
            if (currentBranch) requestedBranch = currentBranch;
          }
          if (requestedRef) {
            try {
              sha = await safeHostGit(realSource, ["rev-parse", "--verify", "--end-of-options", `${requestedRef}^{commit}`]);
            } catch {
              if (!requestedRef.startsWith("origin/") && !requestedRef.startsWith("refs/")) {
                sha = await safeHostGit(realSource, ["rev-parse", "--verify", "--end-of-options", `refs/remotes/origin/${requestedRef}^{commit}`]).catch(() => "");
              }
              if (!sha) throw new Error(`[paseo-msb] Unknown base ref '${requestedRef}' in ${realSource}. Run Sync (devbox_sync_projects) first if it was pushed recently.`);
            }
          }
        }

        recordForge = parsedOrigin.forge;
        recordRepo = parsedOrigin.label;
        recordUrl = parsedOrigin.url ?? "";
        recordBranch = sanitizeBranch(requestedBranch ?? request.title, `task-${instance}`);
        effectiveForgeAccess = recordForge !== "public" && recordForge !== "none" ? requestedForgeAccess : true;
        helperArgs = [
          "create", "--mode", effectiveMode, "--forge", parsedOrigin.forge, "--branch", recordBranch, "--instance", instance,
          ...memoryCliArgs(memoryGb),
          ...(internet !== "allow" ? ["--internet", internet] : []),
          ...(effectiveForgeAccess === false ? ["--forge-access", "deny"] : []),
          ...lanAllow.flatMap((r) => ["--lan-allow", r]),
          ...secrets.flatMap((s) => ["--secret", s]),
          ...(parsedOrigin.repo ? ["--repo", parsedOrigin.repo] : parsedOrigin.url ? ["--url", parsedOrigin.url] : []),
          ...(sha && /^[0-9a-f]{7,40}$/.test(sha) ? ["--sha", sha] : []),
        ];
      }

      const record = await createAndRecordSandbox(helperArgs, {
        instance, mode: effectiveMode, forge: recordForge, repo: recordRepo, url: recordUrl, branch: recordBranch, lanAllow, secrets, internet, forgeAccess: effectiveForgeAccess,
      });

      const nextMeta = { ...(request.metadata ?? {}), "paseo-msb": sandboxMeta(record) };
      if (!hasDeclaredForge(record)) delete (nextMeta as Record<string, unknown>)["paseo-msb.forgeAccess"];
      return {
        ...request,
        source: { kind: "directory" as const, path: record.projectRoot, ...(projectId ? { projectId } : {}) },
        metadata: nextMeta,
      };
    }),

    server.addHook("worktree.create.before", async () => {
      throw new Error("[paseo-msb] Host Git worktrees are disabled. Bots must use devbox_create_workspace({ project: 'forge/owner/name', branch, title }) to create an isolated microVM workspace.");
    }),

    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      const live = await ensureSandboxRunning(requireSandboxOrThrow(await resolveSandbox(request.cwd), request.cwd, "agent.open"));
      const isChildAgent = Boolean(request.labels["paseo.parent-server-id"] || request.labels["paseo.parent-agent-id"]);
      if (live.mode === "bot" && isChildAgent) {
        throw new Error("[paseo-msb] Bots cannot spawn child agents inside a Bot microVM (manual UI-only). Call devbox_create_workspace first, then create_agent with that workspaceId.");
      }
      // Keep Paseo workspace metadata in sync asynchronously so agent launch never blocks on setMetadata.
      if (request.workspaceId) {
        void paseo.workspaces.ref(request.workspaceId).setMetadata({ "paseo-msb": sandboxMeta(live) }).catch(() => {});
      }
      const disableAskQuestions = isChildAgent || request.metadata?.["paseo-msb.askQuestions"] === false;
      const wrap = buildWrap("agent", live, request.cwd, disableAskQuestions);
      const extraNotes: string[] = [];
      if (live.mode !== "bot") {
        const internetMode = live.internet ?? "allow";
        extraNotes.push(
          internetMode === "allow"
            ? "Isolated KVM microVM (root inside the VM): Docker and headless Chromium are preinstalled, and you can install extra packages/tools as needed (apt, npm, uv); files outside /workspace are reset on rebuild."
            : "Isolated KVM microVM (root inside the VM, restricted internet): Docker and headless Chromium are preinstalled; files outside /workspace are reset on rebuild.",
        );
        if (hasDeclaredForge(live) && live.forgeAccess !== false) {
          try {
            const forgeMeta = (await listForgeCredentials()).find((f) => f.name === live.forge);
            const hosts = forgeMeta ? Array.from(new Set([forgeMeta.host, ...forgeMeta.apiHosts].filter(Boolean))).join(", ") : "";
            if (forgeMeta?.hasToken && hosts) {
              extraNotes.push(
                `Forge API token for '${forgeMeta.name}' is available in $FORGE_TOKEN (placeholder substituted outside the microVM on HTTPS requests to ${hosts}; no gh/tea CLI preinstalled, call the forge HTTPS API directly).`,
              );
            }
          } catch {}
        }
      }
      if (live.secrets?.length) {
        try {
          const byName = new Map((await listSecrets()).map((s) => [s.name, s]));
          const entries = live.secrets
            .map((n) => byName.get(n))
            .filter((s): s is SecretMetadata => Boolean(s))
            .map((s) => {
              const hosts = s.hosts.map((h) => (s.port === 443 ? h : `${h}:${s.port}`)).join(", ");
              return `${s.env} -> ${hosts}${s.description ? ` (${s.description})` : ""}`;
            });
          if (entries.length > 0) {
            extraNotes.push(
              `Host-proxied custom API secrets available as env vars in this microVM (real values are injected outside the microVM on HTTPS requests to their allowed hosts): ${entries.join("; ")}.`,
            );
          }
        } catch {}
      }
      if (live.mode === "worker") {
        return { ...request, wrap, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...extraNotes] };
      }
      const { defaultProvider, altProviders } = getWorkerModelHints();
      const otherModelsHint = altProviders.length ? ` (other providers/models: ${altProviders.join(", ")})` : "";
      const delegateHint = LAN_ENABLED
        ? `create isolated Worker microVMs with devbox_create_workspace (omit lanAllow and secrets for standard workspaces; call devbox_list_secrets to discover available custom API secrets and pass narrowest RFC1918 lanAllow and/or secrets + reason directly without asking in text first when needed), then launch an agent in that new Worker workspace with create_agent({ workspaceId, title, provider: '${defaultProvider}', initialPrompt })${otherModelsHint}.`
        : `create isolated Worker microVMs with devbox_create_workspace (call devbox_list_secrets to discover available custom API secrets and pass secrets + reason directly when needed), then launch an agent in that new Worker workspace with create_agent({ workspaceId, title, provider: '${defaultProvider}', initialPrompt })${otherModelsHint}.`;
      const prompt = live.mode === "bot"
        ? [
            "Isolated bot microVM: imported repositories are mounted read-only at /projects/<forge>/<owner>/<name>; keep persistent notes/AGENTS.md in /workspace.",
            `Use devbox_sync_projects to refresh /projects mirrors and devbox_import_project to add repos into ${PROJECTS_ROOT}/<forge>/<owner>/<name>.`,
            `To delegate work, ${delegateHint} Never pass your own workspaceId (or any Bot/Full Access workspaceId) to create_agent.`,
          ].join(" ")
        : [
            "Full Access microVM for this workspace.",
            `Work directly in /workspace, spawn subagents in this same workspace by omitting workspaceId in create_agent({ title, provider: '${defaultProvider}', initialPrompt })${otherModelsHint} (great for parallel non-Git tasks on shared /workspace files), or for Git repos ${delegateHint}`,
          ].join(" ");
      const parentInternet = live.internet ?? "allow";
      const parentForgeAccess = hasDeclaredForge(live) ? live.forgeAccess !== false : true;
      const allowHostGitTools = parentInternet !== "deny" && parentForgeAccess;
      const createTool = makeCreateWorkspaceTool(parentInternet, parentForgeAccess);
      return {
        ...request,
        wrap,
        tools: [...(request.tools ?? []), ...(allowHostGitTools ? [importProjectTool, syncProjectsTool] : []), listSecretsTool, createTool],
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), prompt, ...extraNotes],
      };
    }),

    server.addHook("terminal.create.before", async ({ request }) => {
      const live = await ensureSandboxRunning(requireSandboxOrThrow(await resolveSandbox(request.cwd), request.cwd, "terminal.create.before"));
      if (live.mode === "bot" && request.source === "agent") throw new Error("[paseo-msb] Bots cannot open terminals inside a Bot microVM.");
      return { ...request, wrap: buildWrap("terminal", live, request.cwd, request.source === "agent") };
    }),

    server.addHook("command.run.before", async ({ request }) => {
      const live = await ensureSandboxRunning(requireSandboxOrThrow(await resolveSandbox(request.cwd), request.cwd, "command.run.before"));
      return { ...request, wrap: buildWrap("command", live, request.cwd) };
    }),

    server.addHook("workspace.archive.after", async ({ workspace }) => {
      const instance = (await resolveSandbox(workspace.cwd))?.instance;
      if (!instance) return;
      stopPortForwardsForInstance(instance);
      rebuildJobs.delete(instance);
      try { await runHelper(["archive", instance], 25_000); }
      catch (err) { console.error(`[paseo-msb] failed to archive sandbox ${instance}:`, err); }
      invalidateForgesCache();
      await refreshSandboxState(true);
    }),
  ];

  disposers.push(
    registerAgentsAndGateway(server, {
      paseoUserHome: RUNTIME_CONFIG.paseoUserHome,
      enabledAgents: ENABLED_AGENTS,
      agyBin: RUNTIME_CONFIG.agyBin,
      vibeAuthBin: RUNTIME_CONFIG.vibeAuthBin,
      ollamaEnabled: RUNTIME_CONFIG.ollamaUsageEnabled,
      ollamaHelperBin: RUNTIME_CONFIG.ollamaHelperBin,
      ollamaUser: RUNTIME_CONFIG.ollamaUser,
      gatewayEnabled: RUNTIME_CONFIG.gatewayEnabled,
      gatewayHelperBin: RUNTIME_CONFIG.gatewayHelperBin,
      runHelper,
      runHelperWithStdin,
    }),
    registerHealth(server, {
      enabledAgents: ENABLED_AGENTS,
      gatewayEnabled: RUNTIME_CONFIG.gatewayEnabled,
      ollamaEnabled: RUNTIME_CONFIG.ollamaUsageEnabled,
      runHelper,
      getSandboxMode: (instance) => Object.values(readState()).find((s) => s.instance === instance)?.mode,
      isInstanceRebuilding: (instance) => rebuildJobs.get(instance)?.status === "running",
      runInstanceRebuild: async (instance) => {
        if (rebuildJobs.get(instance)?.status === "running") throw new Error("Workspace is already rebuilding.");
        const startedAt = new Date().toISOString();
        rebuildJobs.set(instance, { status: "running", startedAt });
        stopPortForwardsForInstance(instance);
        try {
          await runHelper(["rebuild", instance], 180_000);
          if (isDisposed()) return;
          const state = await refreshSandboxState(true);
          const updated = Object.values(state).find((s) => s.instance === instance);
          if (updated) {
            const wsList = await server.paseo.workspaces.list().catch(() => null) as { workspaces?: Array<{ id?: string; cwd?: string; directory?: string; workspaceDirectory?: string; metadata?: Record<string, unknown> }>; entries?: Array<{ id?: string; cwd?: string; directory?: string; workspaceDirectory?: string; metadata?: Record<string, unknown> }> } | null;
            const items = Array.isArray(wsList) ? wsList : wsList?.workspaces ?? wsList?.entries ?? [];
            const match = items.find((w) => {
              const mInst = (w?.metadata?.["paseo-msb"] as { instance?: unknown } | undefined)?.instance;
              if (mInst === instance) return true;
              const d = w?.workspaceDirectory ?? w?.directory ?? w?.cwd ?? "";
              return d === updated.projectRoot || d.split("/").slice(-2).includes(instance);
            });
            if (match?.id) {
              await server.paseo.workspaces.ref(match.id).setMetadata({ "paseo-msb": sandboxMeta(updated) }).catch(() => {});
            }
          }
          if (!isDisposed() && rebuildJobs.get(instance)?.startedAt === startedAt) {
            rebuildJobs.set(instance, { status: "succeeded", startedAt, finishedAt: new Date().toISOString() });
          }
        } catch (err) {
          if (!isDisposed()) await refreshSandboxState(true).catch(() => {});
          if (!isDisposed() && rebuildJobs.get(instance)?.startedAt === startedAt) {
            rebuildJobs.set(instance, { status: "failed", startedAt, finishedAt: new Date().toISOString(), error: errMsg(err) });
          }
          throw err;
        }
      },
      onInstanceStopped: (instance) => stopPortForwardsForInstance(instance),
      onSandboxesChanged: async () => { await refreshSandboxState(true); },
      isDisposed,
    }),
    registerSettings(server, {
      paseoUserHome: RUNTIME_CONFIG.paseoUserHome,
      gatewayEnabled: RUNTIME_CONFIG.gatewayEnabled,
      gatewayHelperBin: RUNTIME_CONFIG.gatewayHelperBin,
      runHelper,
      runHelperWithStdin,
    }),
    registerSkills(server, {
      runHelper,
      runHelperWithStdin,
    }),
  );

  if (RUNTIME_CONFIG.ollamaUsageEnabled) {
    registerOllamaUsageSource(server, {
      helperBin: RUNTIME_CONFIG.ollamaUsageBin,
      ollamaUser: RUNTIME_CONFIG.ollamaUser,
    });
  }

  let botsWatcher: FSWatcher | null = null;
  let botsDebounce: ReturnType<typeof setTimeout> | null = null, botsInterval: ReturnType<typeof setInterval> | null = null;
  const scheduleBotsReconcile = (delayMs = 2_000, force = true) => {
    if (disposed) return;
    if (botsDebounce) clearTimeout(botsDebounce);
    botsDebounce = setTimeout(() => { botsDebounce = null; void reconcileDeletedPluginBots(isDisposed, force); }, delayMs);
    botsDebounce.unref?.();
  };
  const ensureBotsWatcher = () => {
    if (disposed || botsWatcher || !BOTS_PLUGIN_SETTINGS_FILE || !existsSync(dirname(BOTS_PLUGIN_SETTINGS_FILE))) return;
    try {
      botsWatcher = watch(dirname(BOTS_PLUGIN_SETTINGS_FILE), (_ev, f) => { if (!f || f === basename(BOTS_PLUGIN_SETTINGS_FILE)) scheduleBotsReconcile(2_000, true); });
      botsWatcher.on("error", () => { botsWatcher?.close(); botsWatcher = null; });
    } catch {}
  };
  if (BOTS_PLUGIN_ENABLED && BOTS_PLUGIN_SETTINGS_FILE) {
    ensureBotsWatcher();
    scheduleBotsReconcile(3_000, true);
    botsInterval = setInterval(() => { ensureBotsWatcher(); void reconcileDeletedPluginBots(isDisposed, false); }, 60_000);
    botsInterval.unref?.();
  }

  return () => {
    disposed = true;
    botsReconcileQueued = false;
    if (botsDebounce) clearTimeout(botsDebounce);
    if (botsInterval) clearInterval(botsInterval);
    botsWatcher?.close();
    for (const id of [...activePortForwards.keys()]) stopPortForwardById(id);
    for (const req of [...pendingApprovalRequests.values()]) req.resolve({ approved: false, reason: "Plugin reloaded." });
    rebuildJobs.clear();
    reservedForwardPorts.clear();
    for (const dispose of disposers) if (typeof dispose === "function") dispose();
  };
}
