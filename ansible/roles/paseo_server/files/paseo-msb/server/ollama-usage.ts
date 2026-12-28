import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  balanceToneFromRemaining,
  hashAccountKey,
  toneFromUsedPct,
  unavailable,
  windowFromUsedPct,
  type UsageAccount,
  type UsageBalance,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";

const execFileAsync = promisify(execFile);
// Matches Paseo's 60s usage discovery TTL to stay well under Ollama's 10 req/min limit.
const DISCOVER_CACHE_MS = 60_000;

const windowPayloadSchema = z.object({
  remaining_percent: z.number().min(0).max(100),
  resets_at: z.string().nullish(),
});

const includedCreditsSchema = z.object({
  balance_usd: z.number().nonnegative(),
  allowance_usd: z.number().positive(),
  period_from: z.string().nullish(),
  resets_at: z.string().nullish(),
});

const helperPayloadSchema = z.discriminatedUnion("signedIn", [
  z.object({ signedIn: z.literal(false) }),
  z.object({
    signedIn: z.literal(true),
    accountId: z.string().min(1),
    name: z.string().min(1),
    plan: z.string().nullish(),
    session: windowPayloadSchema.nullish(),
    weekly: windowPayloadSchema.nullish(),
    includedCredits: includedCreditsSchema.nullish(),
    balanceUsd: z.number().nonnegative().nullish(),
    requests7d: z.number().int().nonnegative().nullish(),
  }),
]);

type HelperPayload = z.infer<typeof helperPayloadSchema>;
type SignedInPayload = Extract<HelperPayload, { signedIn: true }>;

const inputSchema = z.object({ accountId: z.string().min(1) });
const clampPct = (value: number): number => Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;

function formatPlanLabel(plan: string | null | undefined): string | undefined {
  const trimmed = plan?.trim();
  if (!trimmed) return undefined;
  return trimmed[0].toUpperCase() + trimmed.slice(1);
}

function buildReport(data: SignedInPayload): UsageReport {
  const windows: UsageWindow[] = [];
  if (data.session) {
    const usedPct = clampPct(100 - data.session.remaining_percent);
    windows.push(
      windowFromUsedPct({
        id: "session",
        label: "Session",
        shortLabel: "5h",
        summary: true,
        utilizationPct: usedPct,
        durationSeconds: 5 * 3600,
        resetsAt: data.session.resets_at ?? null,
        tone: toneFromUsedPct(usedPct),
      }),
    );
  }
  if (data.weekly) {
    const usedPct = clampPct(100 - data.weekly.remaining_percent);
    windows.push(
      windowFromUsedPct({
        id: "weekly",
        label: "Weekly",
        shortLabel: "wk",
        summary: true,
        utilizationPct: usedPct,
        durationSeconds: 7 * 86400,
        resetsAt: data.weekly.resets_at ?? null,
        tone: toneFromUsedPct(usedPct),
      }),
    );
  }
  if (data.includedCredits) {
    const { balance_usd, allowance_usd, period_from, resets_at } = data.includedCredits;
    const usedPct = clampPct(((allowance_usd - balance_usd) / allowance_usd) * 100);
    const fromMs = period_from ? Date.parse(period_from) : Number.NaN;
    const untilMs = resets_at ? Date.parse(resets_at) : Number.NaN;
    const durationSeconds =
      Number.isFinite(fromMs) && Number.isFinite(untilMs) && untilMs > fromMs
        ? Math.round((untilMs - fromMs) / 1000)
        : undefined;
    windows.push(
      windowFromUsedPct({
        id: "monthly",
        label: "Monthly",
        shortLabel: "mo",
        summary: true,
        utilizationPct: usedPct,
        durationSeconds,
        resetsAt: resets_at ?? null,
        tone: toneFromUsedPct(usedPct),
      }),
    );
  }

  const balances: UsageBalance[] = [];
  if (typeof data.balanceUsd === "number" && data.balanceUsd > 0) {
    balances.push({
      id: "credits",
      label: "Usage credits",
      shortLabel: "cr",
      remaining: data.balanceUsd,
      unit: "usd",
      tone: balanceToneFromRemaining(data.balanceUsd),
    });
  }

  if (!windows.length && !balances.length) {
    return unavailable({ kind: "no_quota", detail: "No Ollama Cloud quota windows or credits reported." });
  }
  return {
    status: "available",
    planLabel: formatPlanLabel(data.plan),
    windows,
    ...(balances.length ? { balances } : {}),
    ...(typeof data.requests7d === "number"
      ? { details: [{ id: "requests-7d", label: "Requests (7d)", value: data.requests7d.toLocaleString("en-US") }] }
      : {}),
  };
}

export function registerOllamaUsageSource(
  server: PluginServerContext,
  opts: { helperBin: string; ollamaUser: string },
): void {
  let cachedAccount: Omit<UsageAccount, "report"> | null = null;
  let lastPayload: { data: SignedInPayload; startedAt: number } | null = null;
  let inflight: Promise<HelperPayload> | null = null;

  const execHelper = (): Promise<HelperPayload> => {
    const startedAt = Date.now();
    return execFileAsync("sudo", ["-n", "-u", opts.ollamaUser, opts.helperBin], {
      timeout: 15_000,
      maxBuffer: 256 * 1024,
    }).then(({ stdout }) => {
      const data = helperPayloadSchema.parse(JSON.parse(stdout));
      if (!lastPayload || startedAt >= lastPayload.startedAt) {
        lastPayload = data.signedIn ? { data, startedAt } : null;
      }
      return data;
    });
  };

  const queryHelper = async (force: boolean): Promise<{ data: HelperPayload; fresh: boolean }> => {
    if (force) return { data: await execHelper(), fresh: true };
    if (lastPayload && Date.now() - lastPayload.startedAt < DISCOVER_CACHE_MS) {
      return { data: lastPayload.data, fresh: false };
    }
    if (!inflight) {
      inflight = execHelper().finally(() => {
        inflight = null;
      });
    }
    return { data: await inflight, fresh: true };
  };

  const discover = async (scope: UsageScope): Promise<UsageAccount[]> => {
    if (scope.kind === "session") {
      if (scope.provider !== "pi") return [];
      if (scope.offline) return cachedAccount ? [cachedAccount] : [];
    }
    try {
      const { data, fresh } = await queryHelper(false);
      if (!data.signedIn) {
        cachedAccount = null;
        return [];
      }
      cachedAccount = {
        key: hashAccountKey(data.accountId),
        label: data.name,
        provider: "pi",
        input: { accountId: data.accountId },
      };
      // Attach report only on a fresh read so manual Refresh still calls fetchUsage().
      return [fresh ? { ...cachedAccount, report: buildReport(data) } : cachedAccount];
    } catch (err) {
      console.error("[paseo-msb] ollama usage discover failed:", err instanceof Error ? err.message : String(err));
      return cachedAccount ? [cachedAccount] : [];
    }
  };

  const fetchUsage = async (): Promise<UsageReport> => {
    try {
      const { data } = await queryHelper(true);
      if (!data.signedIn) {
        return unavailable({ kind: "no_quota", detail: "Not signed in to Ollama Cloud (run ollama signin)." });
      }
      return buildReport(data);
    } catch (err) {
      return { status: "error", error: err instanceof Error ? err.message : String(err) };
    }
  };

  server.registerUsageSource({
    id: "ollama-cloud",
    label: "Ollama Cloud",
    icon: "ollama-icon.svg",
    providers: ["pi"],
    input: inputSchema,
    refresh: "automatic",
    cacheTtlMs: 300_000,
    discover,
    fetch: fetchUsage,
  });
}
