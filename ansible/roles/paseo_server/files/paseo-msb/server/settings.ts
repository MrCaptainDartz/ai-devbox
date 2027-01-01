import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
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
import { atomicWrite, spawnWithStdinJson } from "./agents";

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

function parseThinkingLevel(raw: unknown): PiThinkingLevel | null {
  return typeof raw === "string" && (PI_THINKING_LEVELS as readonly string[]).includes(raw)
    ? (raw as PiThinkingLevel)
    : null;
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
      return null;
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

  function buildSnapshot(ws: HelperSettingsPayload, piLevel: PiThinkingLevel | null): DevboxSettings {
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
        if (!name || name.length > 80 || name.startsWith("-") || /[\x00-\x1f\x7f]/.test(name)) {
          throw new Error("Git author name must be 1..80 printable characters and not start with '-'.");
        }
        wsPatch.gitUserName = name;
      }
      if (input.gitUserEmail !== undefined) {
        const email = input.gitUserEmail.trim();
        if (!email || email.length > 120 || email.startsWith("-") || !email.includes("@") || /[\s\x00-\x1f\x7f]/.test(email)) {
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
        const res = await spawnWithStdinJson<GatewaySettingsResult>(
          "sudo",
          ["-n", cfg.gatewayHelperBin, "settings", "set"],
          JSON.stringify({ defaultThinkingLevel: input.piDefaultThinkingLevel }),
          15_000,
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
