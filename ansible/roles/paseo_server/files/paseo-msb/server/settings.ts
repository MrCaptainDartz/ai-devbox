import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { execFile, spawn } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { WORKER_MEMORY_PRESETS_GB } from "../shared/config";
import {
  devboxSettingsSchema,
  getSettingsRpc,
  PI_THINKING_LEVELS,
  updateSettingsRpc,
  type DevboxSettings,
  type PiThinkingLevel,
} from "../shared/settings";

const execFileAsync = promisify(execFile);

export interface SettingsRuntimeConfig {
  paseoUserHome: string;
  gatewayEnabled: boolean;
  gatewayHelperBin: string;
  runHelper: (args: string[], timeoutMs?: number) => Promise<string>;
  runHelperWithStdin: (args: string[], stdinText: string, timeoutMs?: number) => Promise<string>;
}

interface HelperSettingsPayload {
  gitUserName: string;
  gitUserEmail: string;
  idleStopMinutes: number;
  defaultMemoryGb: number;
}

interface GatewaySettingsResult {
  defaultThinkingLevel?: string;
  hostPi?: { models?: Record<string, unknown>; settings?: Record<string, unknown> };
}

function lastErrorLine(stderr: string, fallback: unknown): Error {
  const lines = stderr.trim().split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 ? new Error(lines[lines.length - 1]) : (fallback instanceof Error ? fallback : new Error(String(fallback)));
}

function atomicWrite(path: string, content: string): void {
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

function spawnGatewayStdinJson<T>(helperBin: string, args: string[], stdinText: string, timeoutMs = 15_000): Promise<T> {
  return new Promise((resolveOut, rejectOut) => {
    const child = spawn("sudo", ["-n", helperBin, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", settled = false;
    const finish = (err: Error | null, out = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) rejectOut(err);
      else {
        try { resolveOut(JSON.parse(out.trim()) as T); }
        catch (e) { rejectOut(e instanceof Error ? e : new Error(String(e))); }
      }
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch {}
      finish(new Error("devbox-gateway timed out."));
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => { if (stdout.length < 1024 * 1024) stdout += c; });
    child.stderr.on("data", (c: string) => { if (stderr.length < 128 * 1024) stderr += c; });
    child.once("error", (err) => finish(err));
    child.once("close", (code) => finish(code === 0 ? null : lastErrorLine(stderr, `devbox-gateway exited with code ${code ?? "?"}`), stdout));
    child.stdin.on("error", () => {});
    child.stdin.end(stdinText, "utf8");
  });
}

function parseThinkingLevel(raw: unknown): PiThinkingLevel {
  return typeof raw === "string" && (PI_THINKING_LEVELS as readonly string[]).includes(raw)
    ? (raw as PiThinkingLevel)
    : "max";
}

export function registerSettings(server: PluginServerContext, cfg: SettingsRuntimeConfig): () => void {
  async function readWorkspaceSettings(): Promise<HelperSettingsPayload> {
    const raw = await cfg.runHelper(["settings", "get"], 10_000);
    return JSON.parse(raw.trim()) as HelperSettingsPayload;
  }

  async function readPiThinkingLevel(): Promise<PiThinkingLevel | null> {
    if (!cfg.gatewayEnabled) return null;
    try {
      const { stdout } = await execFileAsync("sudo", ["-n", cfg.gatewayHelperBin, "settings", "get"], {
        timeout: 10_000,
        maxBuffer: 512 * 1024,
      });
      return parseThinkingLevel((JSON.parse(stdout.trim()) as GatewaySettingsResult).defaultThinkingLevel);
    } catch {
      return "max";
    }
  }

  async function writeHostPiSettings(bundle: GatewaySettingsResult["hostPi"], paseo: PluginHandlerContext["paseo"]): Promise<void> {
    if (!bundle?.settings) return;
    const piDir = join(cfg.paseoUserHome, ".pi", "agent");
    mkdirSync(piDir, { recursive: true, mode: 0o700 });
    atomicWrite(join(piDir, "settings.json"), `${JSON.stringify(bundle.settings, null, 2)}\n`);
    await paseo.providers.refresh({ providers: ["pi"] }).catch((err) => {
      console.error("[paseo-msb] paseo providers.refresh(pi) after settings change failed:", err instanceof Error ? err.message : String(err));
    });
  }

  async function buildSnapshot(ws: HelperSettingsPayload, piLevel: PiThinkingLevel | null): Promise<DevboxSettings> {
    return devboxSettingsSchema.parse({
      gitUserName: ws.gitUserName,
      gitUserEmail: ws.gitUserEmail,
      idleStopMinutes: ws.idleStopMinutes,
      defaultMemoryGb: ws.defaultMemoryGb,
      piDefaultThinkingLevel: piLevel,
      gatewayEnabled: cfg.gatewayEnabled,
    });
  }

  const disposers = [
    server.handle(getSettingsRpc, async () => {
      const [ws, piLevel] = await Promise.all([readWorkspaceSettings(), readPiThinkingLevel()]);
      return buildSnapshot(ws, piLevel);
    }),

    server.handle(updateSettingsRpc, async (input, { paseo }) => {
      const wsPatch: Record<string, unknown> = {};
      if (input.gitUserName !== undefined) {
        const name = input.gitUserName.trim();
        if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
          throw new Error("Git author name must be 1..80 printable characters.");
        }
        wsPatch.gitUserName = name;
      }
      if (input.gitUserEmail !== undefined) {
        const email = input.gitUserEmail.trim();
        if (!email || email.length > 120 || !email.includes("@") || /[\s\x00-\x1f\x7f]/.test(email)) {
          throw new Error("Git author email must be a valid email address.");
        }
        wsPatch.gitUserEmail = email;
      }
      if (input.idleStopMinutes !== undefined) {
        const mins = input.idleStopMinutes;
        if (mins !== 0 && (mins < 5 || mins > 1440)) {
          throw new Error("Auto-sleep must be 0 (disabled) or between 5 and 1440 minutes.");
        }
        wsPatch.idleStopMinutes = mins;
      }
      if (input.defaultMemoryGb !== undefined) {
        if (!WORKER_MEMORY_PRESETS_GB.includes(input.defaultMemoryGb)) {
          throw new Error(`Unsupported default RAM preset (${WORKER_MEMORY_PRESETS_GB.map((g) => `${g} GB`).join(", ")}).`);
        }
        wsPatch.defaultMemoryGb = input.defaultMemoryGb;
      }

      let ws: HelperSettingsPayload;
      if (Object.keys(wsPatch).length > 0) {
        const out = JSON.parse(await cfg.runHelperWithStdin(["settings", "set"], JSON.stringify(wsPatch), 10_000)) as {
          settings: HelperSettingsPayload;
        };
        ws = out.settings;
      } else {
        ws = await readWorkspaceSettings();
      }

      let piLevel: PiThinkingLevel | null;
      if (input.piDefaultThinkingLevel !== undefined && cfg.gatewayEnabled) {
        const res = await spawnGatewayStdinJson<GatewaySettingsResult>(
          cfg.gatewayHelperBin,
          ["settings", "set"],
          JSON.stringify({ defaultThinkingLevel: input.piDefaultThinkingLevel }),
        );
        await writeHostPiSettings(res.hostPi, paseo);
        piLevel = parseThinkingLevel(res.defaultThinkingLevel);
      } else {
        piLevel = await readPiThinkingLevel();
      }

      return buildSnapshot(ws, piLevel);
    }),
  ];

  return () => {
    for (const d of disposers) d();
  };
}
