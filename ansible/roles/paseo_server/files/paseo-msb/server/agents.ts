import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  addGatewayModelRpc,
  cancelAgyLoginRpc,
  cancelVibeLoginRpc,
  completeAgyLoginRpc,
  DEFAULT_COMPACTION,
  deleteGatewayModelRpc,
  getAgentsOverviewRpc,
  getOllamaModelInfoRpc,
  listOllamaCatalogRpc,
  normalizeOllamaCloudModel,
  signOutAgyRpc,
  signOutOllamaRpc,
  signOutVibeRpc,
  startAgyLoginRpc,
  startOllamaSigninRpc,
  startVibeLoginRpc,
  updateGatewayModelRpc,
  validateGatewayAlias,
  validateGatewayModel,
  type AgentsOverview,
  type CompactionDefaults,
  type GatewayModel,
  type OllamaCatalogModel,
} from "../shared/agents";

const execFileAsync = promisify(execFile);
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const OLLAMA_CATALOG_TTL_MS = 10 * 60 * 1000;
const AGY_URL_RE = /https:\/\/accounts\.google\.com\/[^\s"'<>]+(?=\s)/;
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const AGY_ACCOUNT_RE = /signed in as\s+([^\s(]+)/i;

export interface AgentsRuntimeConfig {
  paseoUserHome: string;
  enabledAgents: readonly string[];
  agyBin: string;
  vibeAuthBin: string;
  ollamaEnabled: boolean;
  ollamaHelperBin: string;
  ollamaUser: string;
  gatewayEnabled: boolean;
  gatewayHelperBin: string;
  runHelper: (args: string[], timeoutMs?: number) => Promise<string>;
  runHelperWithStdin: (args: string[], stdinText: string, timeoutMs?: number) => Promise<string>;
}

interface HostPiBundle {
  models?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

function lastErrorLine(stderr: string, fallback: unknown): Error {
  const lines = stderr.trim().split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 ? new Error(lines[lines.length - 1]) : (fallback instanceof Error ? fallback : new Error(String(fallback)));
}

async function execJson<T>(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number } = {}): Promise<T> {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: opts.timeout ?? 15_000, maxBuffer: 2 * 1024 * 1024, env: opts.env });
    return JSON.parse(stdout.trim()) as T;
  } catch (err) {
    throw lastErrorLine(typeof (err as { stderr?: unknown })?.stderr === "string" ? (err as { stderr: string }).stderr : "", err);
  }
}

export function spawnWithStdinJson<T>(cmd: string, args: string[], stdinText: string, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolveOut, rejectOut) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const finish = (err: Error | null, out = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectOut(err);
      else {
        try { resolveOut(JSON.parse(out.trim()) as T); } catch (e) { rejectOut(e instanceof Error ? e : new Error(String(e))); }
      }
    };
    const timer = setTimeout(() => {
      killChild(child);
      finish(new Error(`${cmd} timed out.`));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => { if (stdout.length < 2 * 1024 * 1024) stdout += c; });
    child.stderr.on("data", (c: string) => { if (stderr.length < 512 * 1024) stderr += c; });
    child.once("error", (err) => finish(err));
    child.once("close", (code) => finish(code === 0 ? null : lastErrorLine(stderr, `${cmd} exited with code ${code ?? "?"}`), stdout));
    child.stdin.on("error", () => {});
    child.stdin.end(stdinText, "utf8");
  });
}

function killChild(child: ChildProcess | null | undefined): void {
  if (!child) return;
  try { child.kill("SIGTERM"); } catch {}
  setTimeout(() => { try { if (child.exitCode === null) child.kill("SIGKILL"); } catch {} }, 1_000).unref?.();
}

function cleanAgyEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.SSH_CONNECTION;
  delete env.SSH_CLIENT;
  delete env.SSH_TTY;
  return env;
}

export function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

export function readLivePiModelAliases(paseoUserHome: string, fallback: readonly string[]): string[] {
  try {
    const raw = JSON.parse(readFileSync(join(paseoUserHome, ".pi", "agent", "models.json"), "utf8")) as {
      providers?: { devbox?: { models?: Array<{ id?: string }> } };
    };
    const models = raw.providers?.devbox?.models;
    if (Array.isArray(models)) return models.map((m) => (typeof m?.id === "string" ? m.id.trim() : "")).filter(Boolean);
  } catch {}
  return [...fallback];
}

export function registerAgentsAndGateway(server: PluginServerContext, cfg: AgentsRuntimeConfig): () => void {
  const piEnabled = cfg.enabledAgents.includes("pi");
  const agyInstalled = cfg.enabledAgents.includes("antigravity") && existsSync(cfg.agyBin);
  const vibeInstalled = cfg.enabledAgents.includes("mistral-vibe") && existsSync(cfg.vibeAuthBin);

  let pendingAgy: { child: ChildProcess; timer: ReturnType<typeof setTimeout> } | null = null;
  let pendingVibe: { child: ChildProcess; timer: ReturnType<typeof setTimeout> } | null = null;
  let vibeLastError = "";
  let catalogCache: { items: OllamaCatalogModel[]; fetchedAt: number } | null = null;
  const modelInfoCache = new Map<string, { info: { model: string; contextWindow: number; reasoning: boolean; vision: boolean }; fetchedAt: number }>();

  const stopAgy = () => { if (!pendingAgy) return; clearTimeout(pendingAgy.timer); killChild(pendingAgy.child); pendingAgy = null; };
  const stopVibe = () => { if (!pendingVibe) return; clearTimeout(pendingVibe.timer); killChild(pendingVibe.child); pendingVibe = null; };
  const vibeEnv = (): NodeJS.ProcessEnv => ({ ...process.env, HOME: cfg.paseoUserHome, VIBE_TOKEN_STORE: "file" });
  const isHttpsUrl = (raw: string): boolean => { try { return new URL(raw).protocol === "https:"; } catch { return false; } };

  async function syncAgyToDevbox(): Promise<boolean> {
    const srcDir = join(cfg.paseoUserHome, ".gemini", "antigravity-cli");
    if (!existsSync(srcDir)) throw new Error("No Antigravity credentials directory found on host.");
    const tokens: Record<string, string> = {};
    for (const entry of readdirSync(srcDir).sort()) {
      if (!entry.startsWith("antigravity-oauth-token")) continue;
      const full = join(srcDir, entry);
      const st = lstatSync(full);
      if (!st.isSymbolicLink() && st.isFile() && st.size > 0) tokens[entry] = readFileSync(full).toString("base64");
    }
    if (Object.keys(tokens).length === 0) throw new Error("No Antigravity OAuth token files found after sign-in.");
    let settings: Record<string, unknown> | null = null;
    const spath = join(srcDir, "settings.json");
    try {
      if (existsSync(spath) && !lstatSync(spath).isSymbolicLink() && lstatSync(spath).isFile()) {
        const obj = JSON.parse(readFileSync(spath, "utf8")) as unknown;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          settings = { ...(obj as Record<string, unknown>) };
          delete settings.trustedWorkspaces;
        }
      }
    } catch {}
    const out = JSON.parse(await cfg.runHelperWithStdin(["agy-auth", "sync"], JSON.stringify({ tokens, settings }), 15_000)) as { mirrored?: boolean };
    return Boolean(out.mirrored);
  }

  async function readAgyStatus(): Promise<AgentsOverview["antigravity"]> {
    if (!agyInstalled) return { installed: false, signedIn: false, account: "", mirrored: false, loginPending: false };
    let signedIn = false, account = "", error: string | undefined;
    try {
      const { stdout, stderr } = await execFileAsync(cfg.agyBin, ["login", "--status"], { env: cleanAgyEnv(cfg.paseoUserHome), cwd: cfg.paseoUserHome, timeout: 10_000 });
      signedIn = true;
      account = `${stdout}\n${stderr}`.match(AGY_ACCOUNT_RE)?.[1] ?? "";
    } catch (err) {
      const out = `${(err as { stdout?: string })?.stdout ?? ""}\n${(err as { stderr?: string })?.stderr ?? ""}`;
      if (!/not signed in/i.test(out)) error = lastErrorLine(out, err).message;
    }
    let mirrored = false;
    try {
      mirrored = Boolean((JSON.parse(await cfg.runHelper(["agy-auth", "status"], 10_000)) as { mirrored?: boolean }).mirrored);
    } catch (err) {
      if (!error) error = err instanceof Error ? err.message : String(err);
    }
    return { installed: true, signedIn, account, mirrored, loginPending: Boolean(pendingAgy), ...(error ? { error } : {}) };
  }

  async function startAgyLogin(): Promise<{ url: string }> {
    if (!agyInstalled) throw new Error("Antigravity is not installed on this host.");
    stopAgy();
    return new Promise((resolveUrl, rejectUrl) => {
      const child = spawn(cfg.agyBin, ["login", "--no-browser"], { cwd: cfg.paseoUserHome, env: cleanAgyEnv(cfg.paseoUserHome), stdio: ["pipe", "pipe", "pipe"] });
      let buf = "", settled = false;
      const startTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (pendingAgy?.child === child) pendingAgy = null;
        killChild(child);
        rejectUrl(new Error("Timed out waiting for Antigravity sign-in URL."));
      }, 15_000);
      pendingAgy = { child, timer: startTimer };
      const onData = (chunk: string) => {
        if (buf.length < 32_768) buf += chunk;
        if (settled) return;
        const m = buf.replace(ANSI_RE, "").match(AGY_URL_RE);
        if (m) {
          settled = true;
          clearTimeout(startTimer);
          const timer = setTimeout(() => { if (pendingAgy?.child === child) stopAgy(); }, LOGIN_TIMEOUT_MS);
          timer.unref?.();
          pendingAgy = { child, timer };
          resolveUrl({ url: m[0] });
        }
      };
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.once("error", (err) => { clearTimeout(startTimer); if (pendingAgy?.child === child) stopAgy(); if (!settled) { settled = true; rejectUrl(err); } });
      child.once("close", (code) => {
        clearTimeout(startTimer);
        if (pendingAgy?.child === child) { clearTimeout(pendingAgy.timer); pendingAgy = null; }
        if (!settled) { settled = true; rejectUrl(lastErrorLine(buf, `agy login exited with code ${code ?? "?"}`)); }
      });
    });
  }

  async function completeAgyLogin(rawCode: string): Promise<{ signedIn: boolean; account: string; mirrored: boolean }> {
    const code = rawCode.trim();
    if (!code || code.length > 4096 || /[\0\r\n]/.test(code)) throw new Error("Authorization code or callback URL must be a single non-empty line.");
    const active = pendingAgy;
    if (!active || active.child.exitCode !== null || !active.child.stdin) throw new Error("No active Antigravity sign-in session. Click Sign in again.");
    const child = active.child;
    await new Promise<void>((resolveDone, rejectDone) => {
      let out = "", settled = false;
      const timer = setTimeout(() => { if (settled) return; settled = true; stopAgy(); rejectDone(new Error("Timed out completing Antigravity sign-in.")); }, 25_000);
      const collect = (c: string) => { if (out.length < 32_768) out += c; };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
      child.once("close", (rc) => {
        clearTimeout(timer);
        if (pendingAgy?.child === child) { clearTimeout(pendingAgy.timer); pendingAgy = null; }
        if (settled) return;
        settled = true;
        if (rc === 0) resolveDone();
        else rejectDone(lastErrorLine(out, `Antigravity sign-in failed (exit ${rc ?? "?"}).`));
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(`${code}\n`, "utf8");
    });
    const mirrored = await syncAgyToDevbox();
    const st = await readAgyStatus();
    return { signedIn: st.signedIn, account: st.account, mirrored };
  }

  async function signOutAgy(): Promise<void> {
    if (!agyInstalled) return;
    stopAgy();
    await execFileAsync(cfg.agyBin, ["logout"], { env: cleanAgyEnv(cfg.paseoUserHome), cwd: cfg.paseoUserHome, timeout: 10_000 }).catch(() => {});
    const srcDir = join(cfg.paseoUserHome, ".gemini", "antigravity-cli");
    try {
      for (const e of existsSync(srcDir) ? readdirSync(srcDir) : []) {
        if (!e.startsWith("antigravity-oauth-token")) continue;
        const full = join(srcDir, e);
        const st = lstatSync(full);
        if (!st.isSymbolicLink() && st.isFile()) unlinkSync(full);
      }
    } catch {}
    await cfg.runHelper(["agy-auth", "rm"], 10_000);
  }

  async function readVibeStatus(): Promise<AgentsOverview["mistralVibe"]> {
    if (!vibeInstalled) return { installed: false, signedIn: false, expired: false, loginPending: false };
    try {
      const p = await execJson<{ signedIn?: boolean; expired?: boolean }>(cfg.vibeAuthBin, ["status"], { env: vibeEnv(), timeout: 10_000 });
      return {
        installed: true,
        signedIn: Boolean(p.signedIn),
        expired: Boolean(p.expired),
        loginPending: Boolean(pendingVibe),
        ...(vibeLastError && !pendingVibe ? { error: vibeLastError } : {}),
      };
    } catch (err) {
      return { installed: true, signedIn: false, expired: false, loginPending: Boolean(pendingVibe), error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function startVibeLogin(): Promise<{ verificationUri: string; verificationUriComplete: string; userCode: string }> {
    if (!vibeInstalled) throw new Error("Mistral Vibe is not installed on this host.");
    stopVibe();
    vibeLastError = "";
    return new Promise((resolveCode, rejectCode) => {
      const child = spawn(cfg.vibeAuthBin, ["device-login"], { env: vibeEnv(), stdio: ["ignore", "pipe", "pipe"] });
      let lineBuf = "", stderr = "", settled = false, completed = false;
      const startTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (pendingVibe?.child === child) pendingVibe = null;
        killChild(child);
        rejectCode(new Error("Timed out requesting Mistral Vibe device code."));
      }, 25_000);
      pendingVibe = { child, timer: startTimer };
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(line) as Record<string, unknown>; } catch { return; }
        if (msg.event === "code" && typeof msg.verificationUri === "string" && typeof msg.userCode === "string" && !settled) {
          if (!isHttpsUrl(msg.verificationUri)) {
            settled = true;
            clearTimeout(startTimer);
            if (pendingVibe?.child === child) pendingVibe = null;
            killChild(child);
            rejectCode(new Error("Mistral Vibe returned a non-HTTPS verification URL."));
            return;
          }
          const uriComplete = typeof msg.verificationUriComplete === "string" && isHttpsUrl(msg.verificationUriComplete) ? msg.verificationUriComplete : "";
          settled = true;
          clearTimeout(startTimer);
          const ms = Math.min(LOGIN_TIMEOUT_MS, Math.max(60_000, Number(msg.expiresIn || 600) * 1000));
          const timer = setTimeout(() => { if (pendingVibe?.child === child) stopVibe(); }, ms);
          timer.unref?.();
          pendingVibe = { child, timer };
          resolveCode({
            verificationUri: msg.verificationUri,
            verificationUriComplete: uriComplete,
            userCode: msg.userCode,
          });
        } else if (msg.event === "done") {
          completed = true;
          if (pendingVibe?.child === child) { clearTimeout(pendingVibe.timer); pendingVibe = null; vibeLastError = ""; }
          void server.paseo.providers.refresh({ providers: ["mistral-vibe"] }).catch(() => {});
        } else if (msg.event === "error") {
          completed = true;
          const text = typeof msg.error === "string" ? msg.error : "Mistral Vibe sign-in failed.";
          const wasActive = pendingVibe?.child === child;
          if (wasActive) { clearTimeout(pendingVibe!.timer); pendingVibe = null; }
          if (!settled) { settled = true; clearTimeout(startTimer); rejectCode(new Error(text)); }
          else if (wasActive) vibeLastError = text;
        }
      };
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (c: string) => {
        lineBuf += c;
        let nl: number;
        while ((nl = lineBuf.indexOf("\n")) !== -1) { handleLine(lineBuf.slice(0, nl)); lineBuf = lineBuf.slice(nl + 1); }
      });
      child.stderr.on("data", (c: string) => { if (stderr.length < 16_384) stderr += c; });
      child.once("error", (err) => {
        clearTimeout(startTimer);
        const wasActive = pendingVibe?.child === child;
        if (wasActive) stopVibe();
        if (!settled) { settled = true; rejectCode(err); }
        else if (!completed && wasActive) vibeLastError = err.message;
      });
      child.once("close", (code) => {
        clearTimeout(startTimer);
        if (lineBuf.trim()) handleLine(lineBuf);
        const wasActive = pendingVibe?.child === child;
        if (wasActive) { clearTimeout(pendingVibe!.timer); pendingVibe = null; }
        if (!settled) { settled = true; rejectCode(lastErrorLine(stderr, `devbox-vibe-auth exited with code ${code ?? "?"}`)); }
        else if (!completed && wasActive && !vibeLastError) vibeLastError = lastErrorLine(stderr, `Mistral Vibe sign-in ended unexpectedly (exit ${code ?? "?"}).`).message;
      });
    });
  }

  const ollamaJson = <T,>(sub: "status" | "signin" | "signout", timeout = 20_000): Promise<T> => {
    if (!cfg.ollamaEnabled) return Promise.reject(new Error("Ollama is disabled on this host."));
    return execJson<T>("sudo", ["-n", "-u", cfg.ollamaUser, cfg.ollamaHelperBin, sub], { timeout });
  };

  async function listOllamaCatalog(): Promise<OllamaCatalogModel[]> {
    if (catalogCache && Date.now() - catalogCache.fetchedAt < OLLAMA_CATALOG_TTL_MS) return catalogCache.items;
    const resp = await fetch("https://ollama.com/api/tags", { signal: AbortSignal.timeout(8_000) });
    if (!resp.ok) throw new Error(`Ollama catalog returned HTTP ${resp.status}.`);
    const data = (await resp.json()) as { models?: Array<{ name?: string; capabilities?: string[] }> };
    const seen = new Set<string>();
    const items: OllamaCatalogModel[] = [];
    for (const m of data.models ?? []) {
      const name = typeof m?.name === "string" ? m.name.trim() : "";
      const caps = Array.isArray(m.capabilities) ? m.capabilities.map((c) => String(c).toLowerCase()) : [];
      if (!name || seen.has(name) || (caps.length > 0 && !caps.includes("completion"))) continue;
      seen.add(name);
      items.push({ name, cloudModel: normalizeOllamaCloudModel(name) });
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    catalogCache = { items, fetchedAt: Date.now() };
    return items;
  }

  async function fetchOllamaModelInfo(rawModel: string): Promise<{ model: string; contextWindow: number; reasoning: boolean; vision: boolean }> {
    const norm = normalizeOllamaCloudModel(rawModel);
    if (!norm || validateGatewayModel(`ollama_chat/${norm}`)) throw new Error("Invalid Ollama Cloud model name.");
    const cached = modelInfoCache.get(norm);
    if (cached && Date.now() - cached.fetchedAt < OLLAMA_CATALOG_TTL_MS) return cached.info;
    const resp = await fetch("https://ollama.com/api/show", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: norm }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!resp.ok) throw new Error(`Ollama model '${norm}' not found on ollama.com (HTTP ${resp.status}).`);
    const data = (await resp.json()) as { capabilities?: string[]; model_info?: Record<string, unknown> };
    const caps = Array.isArray(data.capabilities) ? data.capabilities.map((c) => String(c).toLowerCase()) : [];
    let ctx: number | null = null;
    if (data.model_info && typeof data.model_info === "object") {
      for (const [k, v] of Object.entries(data.model_info)) {
        if (k.endsWith(".context_length") && typeof v === "number" && Number.isInteger(v) && v >= 1024 && v <= 10_000_000) {
          ctx = v;
          break;
        }
      }
    }
    if (ctx === null) throw new Error(`Could not detect context window for '${norm}' on ollama.com.`);
    const info = { model: norm, contextWindow: ctx, reasoning: caps.includes("thinking"), vision: caps.includes("vision") };
    if (modelInfoCache.size > 128) modelInfoCache.clear();
    modelInfoCache.set(norm, { info, fetchedAt: Date.now() });
    return info;
  }

  async function writeHostPi(bundle: HostPiBundle | undefined, paseo: PluginHandlerContext["paseo"]): Promise<void> {
    if (!piEnabled || !bundle?.models || !bundle?.settings) return;
    const piDir = join(cfg.paseoUserHome, ".pi", "agent");
    mkdirSync(piDir, { recursive: true, mode: 0o700 });
    atomicWrite(join(piDir, "models.json"), `${JSON.stringify(bundle.models, null, 2)}\n`);
    atomicWrite(join(piDir, "settings.json"), `${JSON.stringify(bundle.settings, null, 2)}\n`);
    await paseo.providers.refresh({ providers: ["pi"] }).catch((err) => {
      console.error("[paseo-msb] paseo providers.refresh(pi) after gateway change failed:", err instanceof Error ? err.message : String(err));
    });
  }

  const requireGatewayAlias = (raw: string): string => {
    if (!cfg.gatewayEnabled) throw new Error("Inference gateway is disabled on this host.");
    const alias = raw.trim().toLowerCase();
    const err = validateGatewayAlias(alias);
    if (err) throw new Error(err);
    return alias;
  };
  const assertApiKey = (key: string): void => {
    if (!key) return;
    if (!key.trim() || Buffer.byteLength(key, "utf8") > 8192 || /[\x00-\x1f\x7f]/.test(key)) {
      throw new Error("API key must be a single non-empty line (max 8192 bytes).");
    }
  };

  const disposers: Array<() => void> = [
    server.handle(getAgentsOverviewRpc, async () => {
      const [antigravity, mistralVibe, ollama, gateway] = await Promise.all([
        readAgyStatus(),
        readVibeStatus(),
        cfg.ollamaEnabled
          ? ollamaJson<{ signedIn?: boolean; name?: string; plan?: string }>("status", 8_000)
              .then((p) => ({ enabled: true, signedIn: Boolean(p.signedIn), name: p.name ?? "", plan: p.plan ?? "" }))
              .catch((err) => ({ enabled: true, signedIn: false, name: "", plan: "", error: err instanceof Error ? err.message : String(err) }))
          : Promise.resolve({ enabled: false, signedIn: false, name: "", plan: "" }),
        cfg.gatewayEnabled
          ? execJson<{ models?: GatewayModel[]; allowedLanBases?: string[]; compactionDefaults?: CompactionDefaults }>("sudo", ["-n", cfg.gatewayHelperBin, "list"], { timeout: 10_000 })
              .then((p) => ({ enabled: true, models: p.models ?? [], allowedLanBases: p.allowedLanBases ?? [], compactionDefaults: p.compactionDefaults ?? DEFAULT_COMPACTION }))
              .catch((err) => ({ enabled: true, models: [], allowedLanBases: [], compactionDefaults: DEFAULT_COMPACTION, error: err instanceof Error ? err.message : String(err) }))
          : Promise.resolve({ enabled: false, models: [], allowedLanBases: [], compactionDefaults: DEFAULT_COMPACTION }),
      ]);
      return { antigravity, mistralVibe, ollama, gateway };
    }),
    server.handle(startAgyLoginRpc, () => startAgyLogin()),
    server.handle(completeAgyLoginRpc, async (input, ctx) => {
      const res = await completeAgyLogin(input.code);
      void ctx.paseo.providers.refresh({ providers: ["antigravity"] }).catch(() => {});
      return res;
    }),
    server.handle(cancelAgyLoginRpc, async () => { stopAgy(); return { ok: true as const }; }),
    server.handle(signOutAgyRpc, async (_input, ctx) => {
      await signOutAgy();
      void ctx.paseo.providers.refresh({ providers: ["antigravity"] }).catch(() => {});
      return { ok: true as const };
    }),
    server.handle(startVibeLoginRpc, () => startVibeLogin()),
    server.handle(cancelVibeLoginRpc, async () => { stopVibe(); vibeLastError = ""; return { ok: true as const }; }),
    server.handle(signOutVibeRpc, async (_input, ctx) => {
      if (vibeInstalled) {
        stopVibe();
        vibeLastError = "";
        await execJson(cfg.vibeAuthBin, ["signout"], { env: vibeEnv() });
        void ctx.paseo.providers.refresh({ providers: ["mistral-vibe"] }).catch(() => {});
      }
      return { ok: true as const };
    }),
    server.handle(startOllamaSigninRpc, async (input) => {
      if (input.reconnect) await ollamaJson("signout");
      const p = await ollamaJson<{ status: "signed_in" | "pending"; url?: string; name?: string; plan?: string }>("signin");
      return { status: p.status, url: p.url ?? "", name: p.name ?? "", plan: p.plan ?? "" };
    }),
    server.handle(signOutOllamaRpc, async () => { await ollamaJson("signout"); return { ok: true as const }; }),
    server.handle(listOllamaCatalogRpc, async () => ({ models: await listOllamaCatalog() })),
    server.handle(getOllamaModelInfoRpc, (input) => fetchOllamaModelInfo(input.model)),
    server.handle(addGatewayModelRpc, async (input, ctx) => {
      const alias = requireGatewayAlias(input.alias);
      let model = "", apiBase = "", apiKey = "";
      let contextWindow = input.contextWindow;
      let reasoning = input.reasoning;
      let vision = input.vision;
      if (input.source === "ollama") {
        if (!cfg.ollamaEnabled) throw new Error("Ollama is disabled on this host.");
        const norm = normalizeOllamaCloudModel(input.model);
        if (!norm) throw new Error("Ollama Cloud model name is required.");
        model = `ollama_chat/${norm}`;
        const mErr = validateGatewayModel(model);
        if (mErr) throw new Error(mErr);
        const info = await fetchOllamaModelInfo(norm);
        contextWindow = info.contextWindow;
        reasoning = info.reasoning;
        vision = info.vision;
      } else {
        model = input.model.trim();
        const mErr = validateGatewayModel(model);
        if (mErr) throw new Error(mErr);
        apiBase = (input.apiBase ?? "").trim().replace(/\/+$/, "");
        apiKey = input.apiKey ?? "";
        assertApiKey(apiKey);
      }
      const payload = {
        alias,
        model,
        ...(apiBase ? { apiBase } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
        input: vision ? ["text", "image"] : ["text"],
        ...(input.compactionReserveTokens !== undefined ? { compactionReserveTokens: input.compactionReserveTokens } : {}),
        ...(input.compactionKeepRecentTokens !== undefined ? { compactionKeepRecentTokens: input.compactionKeepRecentTokens } : {}),
      };
      const res = await spawnWithStdinJson<{ model: GatewayModel; models: GatewayModel[]; hostPi?: HostPiBundle }>(
        "sudo", ["-n", cfg.gatewayHelperBin, "add"], JSON.stringify(payload), 60_000,
      );
      await writeHostPi(res.hostPi, ctx.paseo);
      return { model: res.model, models: res.models };
    }),
    server.handle(deleteGatewayModelRpc, async (input, ctx) => {
      const alias = requireGatewayAlias(input.alias);
      const res = await execJson<{ deleted: string; models: GatewayModel[]; hostPi?: HostPiBundle }>(
        "sudo", ["-n", cfg.gatewayHelperBin, "rm", alias], { timeout: 60_000 },
      );
      await writeHostPi(res.hostPi, ctx.paseo);
      return { deleted: res.deleted, models: res.models };
    }),
    server.handle(updateGatewayModelRpc, async (input, ctx) => {
      const alias = requireGatewayAlias(input.alias);
      const apiKey = input.apiKey ?? "";
      assertApiKey(apiKey);
      const payload = {
        ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
        ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
        ...(input.vision !== undefined ? { input: input.vision ? ["text", "image"] : ["text"] } : {}),
        ...(input.compactionReserveTokens !== undefined ? { compactionReserveTokens: input.compactionReserveTokens } : {}),
        ...(input.compactionKeepRecentTokens !== undefined ? { compactionKeepRecentTokens: input.compactionKeepRecentTokens } : {}),
        ...(apiKey ? { apiKey } : {}),
      };
      const res = await spawnWithStdinJson<{ model: GatewayModel; models: GatewayModel[]; hostPi?: HostPiBundle }>(
        "sudo", ["-n", cfg.gatewayHelperBin, "update", alias], JSON.stringify(payload), 60_000,
      );
      await writeHostPi(res.hostPi, ctx.paseo);
      return { model: res.model, models: res.models };
    }),
  ];

  return () => {
    stopAgy();
    stopVibe();
    for (const dispose of disposers) if (typeof dispose === "function") dispose();
  };
}
