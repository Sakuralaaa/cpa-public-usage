// Provider quota payload → QuotaWindow[].
// Codex / Claude normalizers adapted from magoz/usage (MIT, Copyright (c) 2026 Magoz):
// https://github.com/magoz/usage/blob/main/lib/usage/normalize.ts
import type { QuotaWindow } from "./types";

type JsonRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
};

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value * 10) / 10));

export const parseReset = (value: unknown): number | undefined => {
  if (typeof value === "string" && !/^\d+(\.\d+)?$/.test(value.trim())) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const numeric = finiteNumber(value);
  if (numeric === undefined || numeric <= 0) return undefined;
  return numeric > 10_000_000_000 ? numeric : numeric * 1000;
};

const window = (
  id: string,
  label: string,
  usedPercent: number,
  resetsAt: number | undefined,
  durationMinutes: number | null,
  scoped = false,
): QuotaWindow => {
  const used = clamp(usedPercent);
  return {
    id,
    label,
    usedPercent: used,
    remainingPercent: clamp(100 - used),
    resetsAt: resetsAt === undefined ? null : new Date(resetsAt).toISOString(),
    durationMinutes,
    ...(scoped ? { scoped: true } : {}),
  };
};

const labelForMinutes = (minutes: number | null, fallback: string) =>
  minutes === 300 ? "5h" : minutes === 10_080 ? "weekly" : minutes === 1_440 ? "daily" : fallback;

// ---------- Codex: GET https://chatgpt.com/backend-api/wham/usage ----------
const codexWindow = (fallbackId: string, raw: unknown, now: number): QuotaWindow | undefined => {
  if (!isRecord(raw)) return undefined;
  const used = finiteNumber(raw.used_percent);
  if (used === undefined) return undefined;
  const seconds = finiteNumber(raw.limit_window_seconds);
  const absolute = parseReset(raw.reset_at);
  const relative = finiteNumber(raw.reset_after_seconds);
  const reset = absolute ?? (relative === undefined ? undefined : now + Math.max(0, relative) * 1000);
  const minutes = seconds === undefined ? null : Math.round(seconds / 60);
  const label = labelForMinutes(minutes, fallbackId);
  const id = label === "5h" ? "five-hour" : label === "weekly" ? "weekly" : fallbackId;
  return window(id, label, used, reset, minutes);
};

export const normalizeCodexUsage = (payload: unknown, now = Date.now()) => {
  if (!isRecord(payload)) return { windows: [] as QuotaWindow[], plan: null as string | null };
  const limit = isRecord(payload.rate_limit) ? payload.rate_limit : undefined;
  const windows = limit
    ? [codexWindow("primary", limit.primary_window, now), codexWindow("secondary", limit.secondary_window, now)].filter(
        (item): item is QuotaWindow => item !== undefined,
      )
    : [];
  const plan = typeof payload.plan_type === "string" && payload.plan_type ? payload.plan_type : null;
  return { windows, plan };
};

/** Fallback from CPA's observed response headers (auth-files `quota.signals`). */
export const codexSignalsFallback = (quota: unknown): QuotaWindow[] => {
  if (!isRecord(quota) || !isRecord(quota.signals)) return [];
  const s = quota.signals;
  return (["Primary", "Secondary"] as const).flatMap((name) => {
    const used = finiteNumber(s[`X-Codex-${name}-Used-Percent`]);
    const minutes = finiteNumber(s[`X-Codex-${name}-Window-Minutes`]);
    if (used === undefined || minutes === undefined || minutes <= 0) return [];
    const label = labelForMinutes(minutes, name.toLowerCase());
    const id = label === "5h" ? "five-hour" : label === "weekly" ? "weekly" : name.toLowerCase();
    return [window(id, label, used, parseReset(s[`X-Codex-${name}-Reset-At`]), minutes)];
  });
};

// ---------- Claude: GET https://api.anthropic.com/api/oauth/usage ----------
const hiddenScopedModels = ["fable"];

export const normalizeClaudeUsage = (payload: unknown): QuotaWindow[] => {
  if (!isRecord(payload)) return [];
  const standard = (
    [
      ["five-hour", "5h", payload.five_hour, 300],
      ["weekly", "weekly", payload.seven_day, 10_080],
    ] as const
  ).flatMap(([id, label, raw, minutes]) => {
    if (!isRecord(raw)) return [];
    const used = finiteNumber(raw.utilization);
    if (used === undefined) return [];
    return [window(id, label, used, parseReset(raw.resets_at), minutes)];
  });

  const named = (
    [
      ["weekly-scoped-opus", "Opus", payload.seven_day_opus],
      ["weekly-scoped-sonnet", "Sonnet", payload.seven_day_sonnet],
    ] as const
  ).flatMap(([id, label, raw]) => {
    if (!isRecord(raw)) return [];
    const used = finiteNumber(raw.utilization);
    if (used === undefined) return [];
    return [window(id, label, used, parseReset(raw.resets_at), 10_080, true)];
  });

  const scoped = Array.isArray(payload.limits)
    ? payload.limits.flatMap((raw) => {
        if (!isRecord(raw) || raw.kind !== "weekly_scoped") return [];
        const scope = isRecord(raw.scope) ? raw.scope : undefined;
        const model = scope && isRecord(scope.model) ? scope.model : undefined;
        const name = model?.display_name;
        const used = finiteNumber(raw.percent);
        if (typeof name !== "string" || !name || used === undefined) return [];
        if (hiddenScopedModels.some((hidden) => name.trim().toLowerCase().startsWith(hidden))) return [];
        const slug = name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        return [window(`weekly-scoped-${slug}`, name, used, parseReset(raw.resets_at), 10_080, true)];
      })
    : [];

  const seen = new Set<string>();
  return [...standard, ...scoped, ...named].filter((item) => {
    const key = item.label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// ---------- Gemini CLI: POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota ----------
const geminiFamily = (model: string) => {
  const m = model.toLowerCase();
  if (m.includes("flash-lite")) return "Flash Lite";
  if (m.includes("flash")) return "Flash";
  if (m.includes("pro")) return "Pro";
  return null;
};

export const normalizeGeminiCliQuota = (payload: unknown): QuotaWindow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.buckets)) return [];
  const groups = new Map<string, { remaining: number; reset: number | undefined }>();
  for (const bucket of payload.buckets) {
    if (!isRecord(bucket) || typeof bucket.modelId !== "string") continue;
    const family = geminiFamily(bucket.modelId);
    const fraction = finiteNumber(bucket.remainingFraction);
    if (!family || fraction === undefined) continue;
    const reset = parseReset(bucket.resetTime);
    const prev = groups.get(family);
    if (!prev || fraction * 100 < prev.remaining) groups.set(family, { remaining: fraction * 100, reset });
  }
  return ["Pro", "Flash", "Flash Lite"].flatMap((family) => {
    const group = groups.get(family);
    if (!group) return [];
    return [window(`daily-${family.toLowerCase().replace(" ", "-")}`, family, 100 - group.remaining, group.reset, 1_440, family !== "Pro")];
  });
};

// ---------- Antigravity: POST https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels ----------
const antigravityFamily = (model: string) => {
  const m = model.toLowerCase();
  if (m.includes("claude") || m.includes("gpt-oss")) return "Claude";
  if (m.includes("image")) return null;
  if (m.includes("gemini") && m.includes("pro")) return "Gemini Pro";
  if (m.includes("gemini") && m.includes("flash")) return "Gemini Flash";
  return null;
};

export const normalizeAntigravityModels = (payload: unknown): QuotaWindow[] => {
  if (!isRecord(payload) || !isRecord(payload.models)) return [];
  const groups = new Map<string, { remaining: number; reset: number | undefined }>();
  for (const [name, raw] of Object.entries(payload.models)) {
    if (!isRecord(raw) || !isRecord(raw.quotaInfo)) continue;
    const family = antigravityFamily(name);
    if (!family) continue;
    const fraction = finiteNumber(raw.quotaInfo.remainingFraction) ?? 0;
    const reset = parseReset(raw.quotaInfo.resetTime);
    const prev = groups.get(family);
    if (!prev || fraction * 100 < prev.remaining) groups.set(family, { remaining: fraction * 100, reset });
  }
  return ["Claude", "Gemini Pro", "Gemini Flash"].flatMap((family) => {
    const group = groups.get(family);
    if (!group) return [];
    return [window(family.toLowerCase().replace(" ", "-"), family, 100 - group.remaining, group.reset, 300)];
  });
};

// ---------- logged-out detection (from magoz/usage lib/usage/login.ts) ----------
const LOGGED_OUT_MESSAGE = /invalid[ _]grant|unauthorized|refresh token|sign[ _-]?in/i;

export const isLoggedOut = (row: JsonRecord) => {
  if (row.requires_sign_in === true) return true;
  const status = typeof row.status === "string" ? row.status : "";
  const message = typeof row.status_message === "string" ? row.status_message : "";
  return status === "error" && LOGGED_OUT_MESSAGE.test(message);
};
