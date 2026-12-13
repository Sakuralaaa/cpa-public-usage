import "server-only";
// Orchestration: one in-process snapshot cache (single-flight) plus per-account quota samples
// with their own refresh interval and backoff, so public traffic never reaches upstreams directly.
// Per-account sampling/backoff policy adapted from magoz/usage lib/usage/sampling.ts (MIT).
import { loadConfig, upstreamIdentifiers, type Config } from "./config";
import {
  codexSignalsFallback,
  isRecord,
  normalizeAntigravityModels,
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizeGeminiCliQuota,
} from "./normalize";
import { fillBuckets, rangeStart, safeTimeZone, type Granularity } from "./buckets";
import { assembleSnapshot, normalizeAnalytics, providerOf, safeProviderType, scrubSnapshot, type RawAccount } from "./publicize";
import type { PublicSnapshot, QuotaWindow, UsageRange } from "./types";
import {
  RateLimitedError,
  fetchAuthFiles,
  fetchCpampAnalytics,
  managementApiCall,
  managementTarget,
  type ManagementTarget,
} from "./upstream";

type Sample = { windows: QuotaWindow[]; plan: string | null; updatedAt: string | null; nextAllowedAt: number; ok: boolean };

type State = {
  samples: Map<string, Sample>;
  snapshot: PublicSnapshot | null;
  snapshotAt: number;
  inflight: Promise<PublicSnapshot> | null;
};

declare global {
  // oxlint-disable-next-line no-var
  var __cpaPublicUsage: State | undefined;
}

const state: State = (globalThis.__cpaPublicUsage ??= { samples: new Map(), snapshot: null, snapshotAt: 0, inflight: null });

const QUOTA_INTERVAL_MS: Record<string, number> = {
  codex: 5 * 60_000,
  claude: 10 * 60_000,
  "gemini-cli": 5 * 60_000,
  antigravity: 5 * 60_000,
};

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

const CODEX_UA = "codex_cli_rs/0.77.0 (Mac OS 15.5.0; arm64) iTerm.app/3.6.1";

const loadQuota = async (
  target: ManagementTarget,
  provider: string,
  row: Record<string, unknown>,
  config: Config,
): Promise<{ windows: QuotaWindow[]; plan: string | null }> => {
  const authIndex = str(row.auth_index)!;
  if (provider === "codex") {
    const idToken = isRecord(row.id_token) ? row.id_token : {};
    const header: Record<string, string> = { Authorization: "Bearer $TOKEN$", "User-Agent": CODEX_UA };
    const accountId = str(idToken.chatgpt_account_id);
    if (accountId) header["ChatGPT-Account-Id"] = accountId;
    const planFromToken = str(idToken.plan_type);
    try {
      const result = normalizeCodexUsage(
        await managementApiCall(target, { authIndex, method: "GET", url: "https://chatgpt.com/backend-api/wham/usage", header }),
      );
      if (result.windows.length > 0) return { windows: result.windows, plan: result.plan ?? planFromToken };
    } catch (error) {
      if (error instanceof RateLimitedError) throw error;
    }
    const fallback = codexSignalsFallback(row.quota);
    if (fallback.length > 0) return { windows: fallback, plan: planFromToken };
    throw new Error("codex quota unavailable");
  }
  if (provider === "claude") {
    const payload = await managementApiCall(target, {
      authIndex,
      method: "GET",
      url: "https://api.anthropic.com/api/oauth/usage",
      header: {
        Authorization: "Bearer $TOKEN$",
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": `claude-cli/${config.claudeCliVersion} (external, cli)`,
        "x-app": "cli",
      },
    });
    const plan = str(row.organization_type) ?? str(row.rate_limit_tier);
    return { windows: normalizeClaudeUsage(payload), plan: plan ? plan.replace(/^claude_/, "") : null };
  }
  if (provider === "gemini-cli") {
    const project = str(row.project_id);
    const payload = await managementApiCall(target, {
      authIndex,
      method: "POST",
      url: "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota",
      header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json" },
      data: JSON.stringify(project ? { project } : {}),
    });
    return { windows: normalizeGeminiCliQuota(payload), plan: null };
  }
  if (provider === "antigravity") {
    const project = str(row.project_id);
    const payload = await managementApiCall(target, {
      authIndex,
      method: "POST",
      url: "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      header: {
        Authorization: "Bearer $TOKEN$",
        "Content-Type": "application/json",
        "User-Agent": "antigravity/hub/2.23.0 darwin/arm64",
      },
      data: JSON.stringify(project ? { project } : {}),
    });
    return { windows: normalizeAntigravityModels(payload), plan: null };
  }
  throw new Error("unsupported");
};

const resolveRaw = async (target: ManagementTarget, row: Record<string, unknown>, config: Config): Promise<RawAccount> => {
  const type = safeProviderType(row.provider ?? row.type);
  const provider = providerOf(type);
  const base = { row, provider, providerType: type };
  const authIndex = str(row.auth_index);
  const skip = row.disabled === true || provider === "other" || !authIndex;
  if (skip) return { ...base, windows: [], plan: null, quota: provider === "other" ? "unsupported" : "unavailable", updatedAt: null };

  const id = `${provider}:${authIndex}`;
  const now = Date.now();
  const previous = state.samples.get(id);
  const interval = Math.max(QUOTA_INTERVAL_MS[provider] ?? 300_000, config.cacheSeconds * 1000);
  if (previous && now < previous.nextAllowedAt) {
    return { ...base, windows: previous.windows, plan: previous.plan, quota: previous.ok ? "fresh" : previous.windows.length ? "stale" : "unavailable", updatedAt: previous.updatedAt };
  }
  try {
    const result = await loadQuota(target, provider, row, config);
    if (result.windows.length === 0) throw new Error("empty");
    const updatedAt = new Date(now).toISOString();
    state.samples.set(id, { windows: result.windows, plan: result.plan, updatedAt, nextAllowedAt: now + interval, ok: true });
    return { ...base, windows: result.windows, plan: result.plan, quota: "fresh", updatedAt };
  } catch (error) {
    const retry = error instanceof RateLimitedError ? error.retryAfterMs : null;
    const backoff = Math.max(60_000, Math.min(retry ?? interval, 60 * 60_000));
    const windows = previous?.windows ?? [];
    state.samples.set(id, { windows, plan: previous?.plan ?? null, updatedAt: previous?.updatedAt ?? null, nextAllowedAt: now + backoff, ok: false });
    return { ...base, windows, plan: previous?.plan ?? null, quota: windows.length ? "stale" : "unavailable", updatedAt: previous?.updatedAt ?? null };
  }
};

/** Bounded concurrency so a large pool does not fan out hundreds of api-calls at once. */
const mapLimit = async <T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) => {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
};

const loadUsage = async (config: Config): Promise<PublicSnapshot["usage"]> => {
  const now = Date.now();
  const showCost = !config.hideCost;
  const timeZone = safeTimeZone(config.timeZone);
  // Fixed bucket counts aligned to the display zone; the query starts at the first local bucket.
  const ranges: [keyof NonNullable<PublicSnapshot["usage"]>, number, Granularity][] = [
    ["24h", 24, "hour"],
    ["7d", 7, "day"],
    ["30d", 30, "day"],
  ];
  const results = await Promise.all(
    ranges.map(async ([key, count, granularity]) => {
      const payload = await fetchCpampAnalytics(config, rangeStart(now, count, granularity, timeZone), now, granularity);
      return [key, fillBuckets(normalizeAnalytics(payload, showCost), { now, count, granularity, timeZone })] as const;
    }),
  );
  return Object.fromEntries(results) as Record<"24h" | "7d" | "30d", UsageRange>;
};

const createSnapshot = async (): Promise<PublicSnapshot> => {
  const config = loadConfig();
  const target = managementTarget(config);
  const cpampOn = Boolean(config.cpampBaseUrl && config.cpampAdminKey);

  const [accountsResult, usageResult] = await Promise.allSettled([
    (async () => {
      if (!target) return null;
      const rows = (await fetchAuthFiles(target)).filter(isRecord);
      return mapLimit(rows, 6, (row) => resolveRaw(target, row, config));
    })(),
    cpampOn ? loadUsage(config) : Promise.resolve(null),
  ]);

  if (accountsResult.status === "rejected") console.warn("[cpa-public-usage] credential list unavailable");
  if (usageResult.status === "rejected") console.warn("[cpa-public-usage] CPAMP analytics unavailable");

  const raws = accountsResult.status === "fulfilled" ? accountsResult.value ?? [] : null;
  const previous = state.snapshot;
  const fresh = assembleSnapshot({
    title: config.siteTitle,
    timeZone: config.timeZone,
    cacheSeconds: config.cacheSeconds,
    showCost: !config.hideCost,
    sources: {
      quota: !target ? "off" : accountsResult.status === "fulfilled" ? "ok" : "error",
      usage: !cpampOn ? "off" : usageResult.status === "fulfilled" ? "ok" : "error",
    },
    raws: raws ?? [],
    maskMode: config.maskMode,
    hideProviders: config.hideProviders,
    usage: usageResult.status === "fulfilled" ? usageResult.value : (previous?.usage ?? null),
  });
  // Keep the last good account list when the credential list itself failed.
  const result: PublicSnapshot =
    raws === null && previous
      ? { ...fresh, pools: previous.pools, accounts: previous.accounts.map((a) => ({ ...a, status: a.status === "ok" ? "stale" : a.status })) }
      : fresh;
  return scrubSnapshot(result, upstreamIdentifiers(config));
};

export const getPublicSnapshot = async (): Promise<PublicSnapshot> => {
  const ttl = loadConfig().cacheSeconds * 1000;
  if (state.snapshot && Date.now() - state.snapshotAt < ttl) return state.snapshot;
  if (state.inflight) return state.inflight;
  state.inflight = createSnapshot()
    .then((snapshot) => {
      state.snapshot = snapshot;
      state.snapshotAt = Date.now();
      return snapshot;
    })
    .finally(() => {
      state.inflight = null;
    });
  return state.inflight;
};
