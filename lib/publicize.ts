// Pure functions that turn raw upstream data into the whitelisted public snapshot.
// Every public object is rebuilt field by field: nothing from upstream is spread or passed through.
import { safeTimeZone } from "./buckets";
import { isRecord, isLoggedOut } from "./normalize";
import type {
  AccountStatus,
  ProviderId,
  ProviderPool,
  PublicAccount,
  PublicSnapshot,
  QuotaWindow,
  UsageModel,
  UsagePoint,
  UsageRange,
} from "./types";

export type QuotaState = "fresh" | "stale" | "unavailable" | "unsupported";

/** Server-side only. Holds the raw auth-file row so nothing sensitive is lost before masking. */
export type RawAccount = {
  row: Record<string, unknown>;
  provider: ProviderId;
  providerType: string;
  windows: QuotaWindow[];
  plan: string | null;
  quota: QuotaState;
  updatedAt: string | null;
};

const PROVIDER_ORDER: ProviderId[] = ["codex", "claude", "gemini-cli", "antigravity", "other"];
const PROVIDER_NAME: Record<ProviderId, string> = {
  codex: "Codex",
  claude: "Claude",
  "gemini-cli": "Gemini",
  antigravity: "Antigravity",
  other: "",
};

export const providerOf = (type: string): ProviderId => {
  const t = type.trim().toLowerCase();
  if (t === "codex") return "codex";
  if (t === "claude" || t === "anthropic") return "claude";
  if (t === "gemini-cli" || t === "gemini") return "gemini-cli";
  if (t === "antigravity") return "antigravity";
  return "other";
};

const SAFE_TYPE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** Provider type strings are short identifiers like "qwen"; anything else (dots, hosts, emails) becomes "other". */
export const safeProviderType = (type: unknown) => {
  const t = typeof type === "string" ? type.trim().toLowerCase() : "";
  return SAFE_TYPE.test(t) && !looksLikeLocation(t) ? t : "other";
};

/**
 * True for anything that could point back at a host: URLs, IPv4/IPv6 literals, host:port,
 * domain names, emails, file paths or management routes.
 */
const TLD = "com|net|org|io|dev|app|cn|top|xyz|cc|me|co|ai|site|link|cloud|lan|local|internal|home|test|run|sh|tech|online|vip|pro";
const LOCATION_PATTERNS = [
  /:\/\//, // any URL scheme
  /@/, // emails, user@host
  /\b\d{1,3}(\.\d{1,3}){3}\b/, // IPv4
  /::|(^|[^\w])([0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}/, // IPv6
  new RegExp(`(^|[^\\w-])(localhost|[a-z0-9-]+(\\.[a-z0-9-]+)*\\.(${TLD}))(?![\\w-])`), // host names
  /:\d{2,5}(?!\w)/, // :port
  /^\/|\/v\d+\/|management|\\|\.json\b/, // paths, management routes, auth files
];
export const looksLikeLocation = (value: string) => {
  const v = value.trim().toLowerCase();
  return LOCATION_PATTERNS.some((re) => re.test(v));
};

const titleCase = (value: string) => value.replace(/(^|[-_ ])(\w)/g, (_, sep: string, ch: string) => `${sep === "" ? "" : " "}${ch.toUpperCase()}`);

export const providerLabel = (provider: ProviderId, providerType: string) =>
  provider === "other" ? (providerType === "other" ? "Other" : titleCase(providerType)) : PROVIDER_NAME[provider];

const emailOf = (row: Record<string, unknown>) => {
  for (const key of ["email", "account", "label"]) {
    const value = row[key];
    if (typeof value === "string" && value.includes("@")) return value.trim();
  }
  return null;
};

/** `alias` → "Codex #2"; `partial` → "a3***@" (first two characters of the mailbox only). */
export const maskAccount = (
  mode: "alias" | "partial",
  provider: ProviderId,
  providerType: string,
  index: number,
  row: Record<string, unknown>,
) => {
  const alias = `${providerLabel(provider, providerType)} #${index + 1}`;
  if (mode !== "partial") return alias;
  const email = emailOf(row);
  if (!email) return alias;
  const local = email.split("@")[0] ?? "";
  const head = local.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2);
  return head.length > 0 ? `${head}***@` : alias;
};

const SAFE_PLAN = /^[a-zA-Z0-9 ._+-]{1,24}$/;
const safePlan = (plan: string | null) => (plan && SAFE_PLAN.test(plan) ? plan.toLowerCase() : null);

const SAFE_WINDOW_ID = /^[a-z0-9-]{1,48}$/;
const safeWindow = (w: QuotaWindow): QuotaWindow | null => {
  if (!SAFE_WINDOW_ID.test(w.id)) return null;
  const label = typeof w.label === "string" ? w.label.replace(/[^\w .+-]/g, "").slice(0, 32) : "";
  const iso = (value: string | null) => {
    if (!value) return null;
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  };
  return {
    id: w.id,
    label,
    remainingPercent: Number(w.remainingPercent) || 0,
    usedPercent: Number(w.usedPercent) || 0,
    resetsAt: iso(w.resetsAt),
    durationMinutes: typeof w.durationMinutes === "number" ? w.durationMinutes : null,
    ...(w.scoped ? { scoped: true } : {}),
  };
};

/** The binding (smallest) account-wide remaining percentage. */
export const headlineRemaining = (windows: QuotaWindow[]) => {
  const binding = windows.filter((w) => !w.scoped);
  const pool = binding.length > 0 ? binding : windows;
  if (pool.length === 0) return null;
  return Math.min(...pool.map((w) => w.remainingPercent));
};

export const accountStatus = (raw: RawAccount): AccountStatus => {
  const row = raw.row;
  if (row.disabled === true || row.status === "disabled") return "disabled";
  if (isLoggedOut(row)) return "logged-out";
  if (raw.quota === "unsupported") {
    if (row.quota_blocked === true) return "exhausted";
    return "unsupported";
  }
  const remaining = headlineRemaining(raw.windows);
  if (remaining !== null && remaining <= 0) return "exhausted";
  if (row.quota_blocked === true && raw.quota !== "fresh") return "exhausted";
  if (raw.quota === "stale") return "stale";
  if (raw.quota === "unavailable") return "unknown";
  return "ok";
};

const usable = (status: AccountStatus, row: Record<string, unknown>) =>
  status === "ok" || status === "stale" || (status === "unsupported" && row.unavailable !== true && row.status !== "error");

export const buildAccounts = (
  raws: RawAccount[],
  options: { maskMode: "alias" | "partial"; hideProviders: string[] },
) => {
  const visible = raws.filter(
    (raw) => !options.hideProviders.includes(raw.provider) && !options.hideProviders.includes(raw.providerType),
  );
  const sorted = [...visible].sort((a, b) => {
    const d = PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider);
    if (d !== 0) return d;
    if (a.providerType !== b.providerType) return a.providerType.localeCompare(b.providerType);
    const pa = typeof a.row.priority === "number" ? a.row.priority : 0;
    const pb = typeof b.row.priority === "number" ? b.row.priority : 0;
    return pb - pa;
  });
  const counters = new Map<string, number>();
  const accounts: PublicAccount[] = [];
  const statuses: { account: PublicAccount; usable: boolean }[] = [];
  for (const raw of sorted) {
    const groupKey = `${raw.provider}:${raw.providerType}`;
    const index = counters.get(groupKey) ?? 0;
    counters.set(groupKey, index + 1);
    const status = accountStatus(raw);
    const account: PublicAccount = {
      key: `a${accounts.length + 1}`,
      provider: raw.provider,
      providerType: raw.provider === "other" ? raw.providerType : raw.provider,
      alias: maskAccount(options.maskMode, raw.provider, raw.providerType, index, raw.row),
      plan: safePlan(raw.plan),
      status,
      windows: raw.windows.map(safeWindow).filter((w): w is QuotaWindow => w !== null),
    };
    accounts.push(account);
    statuses.push({ account, usable: usable(status, raw.row) });
  }
  return { accounts, statuses };
};

export const buildPools = (statuses: { account: PublicAccount; usable: boolean }[]): ProviderPool[] => {
  const groups = new Map<string, { account: PublicAccount; usable: boolean }[]>();
  for (const entry of statuses) {
    const key = `${entry.account.provider}:${entry.account.providerType}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()].map((entries) => {
    const first = entries[0]!.account;
    const counted = entries.filter((e) => e.account.status !== "disabled");
    const supported = first.provider !== "other" && entries.some((e) => e.account.status !== "unsupported");
    const remainders = counted
      .filter((e) => e.account.status !== "logged-out")
      .map((e) => (e.account.status === "exhausted" ? 0 : headlineRemaining(e.account.windows)))
      .filter((v): v is number => v !== null);
    const resets = counted
      .filter((e) => e.account.status === "exhausted")
      .flatMap((e) => e.account.windows.filter((w) => !w.scoped && w.remainingPercent <= 0 && w.resetsAt).map((w) => Date.parse(w.resetsAt!)))
      .filter((t) => Number.isFinite(t));
    return {
      provider: first.provider,
      providerType: first.providerType,
      total: counted.length,
      available: counted.filter((e) => e.usable).length,
      remainingPercent:
        supported && remainders.length > 0 ? Math.round((remainders.reduce((a, b) => a + b, 0) / remainders.length) * 10) / 10 : null,
      nextResetAt: resets.length > 0 ? new Date(Math.min(...resets)).toISOString() : null,
      supported,
    };
  });
};

// ---------- CPAMP analytics → UsageRange ----------
const n = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const SAFE_MODEL = /^[\w.:/@+-]{1,64}$/;

export const normalizeAnalytics = (payload: unknown, showCost: boolean, topModels = 6): UsageRange => {
  const p = isRecord(payload) ? payload : {};
  const summary = isRecord(p.summary) ? p.summary : {};
  const points: UsagePoint[] = (Array.isArray(p.timeline) ? p.timeline : []).flatMap((raw) => {
    if (!isRecord(raw) || typeof raw.bucket_ms !== "number") return [];
    return [
      {
        t: raw.bucket_ms,
        requests: n(raw.calls),
        tokens: n(raw.total_tokens) || n(raw.tokens),
        cost: showCost ? Math.round(n(raw.cost) * 10000) / 10000 : null,
      },
    ];
  });
  const rawModels: UsageModel[] = (Array.isArray(p.model_stats) ? p.model_stats : []).flatMap((raw) => {
    if (!isRecord(raw) || typeof raw.model !== "string") return [];
    const model = SAFE_MODEL.test(raw.model) && !looksLikeLocation(raw.model) ? raw.model : "other";
    return [{ model, requests: n(raw.calls), tokens: n(raw.total_tokens), cost: showCost ? n(raw.cost) : null }];
  });
  rawModels.sort((a, b) => b.tokens - a.tokens || b.requests - a.requests);
  const head = rawModels.slice(0, topModels);
  const tail = rawModels.slice(topModels);
  if (tail.length > 0) {
    head.push({
      model: "other",
      requests: tail.reduce((s, m) => s + m.requests, 0),
      tokens: tail.reduce((s, m) => s + m.tokens, 0),
      cost: showCost ? tail.reduce((s, m) => s + (m.cost ?? 0), 0) : null,
    });
  }
  const rate = typeof summary.success_rate === "number" ? summary.success_rate : null;
  return {
    requests: n(summary.total_calls) || points.reduce((s, x) => s + x.requests, 0),
    tokens: n(summary.total_tokens) || points.reduce((s, x) => s + x.tokens, 0),
    cost: showCost ? Math.round(n(summary.total_cost) * 100) / 100 : null,
    successRate: rate === null ? null : rate > 1 ? rate / 100 : rate,
    points,
    models: head.map((m) => ({ ...m, cost: m.cost === null ? null : Math.round(m.cost * 100) / 100 })),
  };
};

export const assembleSnapshot = (input: {
  title: string;
  cacheSeconds: number;
  showCost: boolean;
  sources: PublicSnapshot["sources"];
  raws: RawAccount[];
  maskMode: "alias" | "partial";
  hideProviders: string[];
  usage: PublicSnapshot["usage"];
  timeZone?: string;
  now?: Date;
}): PublicSnapshot => {
  const { accounts, statuses } = buildAccounts(input.raws, { maskMode: input.maskMode, hideProviders: input.hideProviders });
  return {
    generatedAt: (input.now ?? new Date()).toISOString(),
    title: input.title.slice(0, 60),
    timeZone: safeTimeZone(input.timeZone),
    sources: input.sources,
    pools: buildPools(statuses),
    accounts,
    usage: input.usage,
    showCost: input.showCost,
    cacheSeconds: input.cacheSeconds,
  };
};

// ---------- defence in depth: final scrub against the deployment's own upstream identifiers ----------

/**
 * Walks the finished snapshot and blanks any string that contains one of the configured upstream
 * identifiers (base URLs, host names, host:port, keys). Normal output never contains them; this
 * guarantees it even if an upstream echoes its own address in a model or plan name.
 */
export const scrubSnapshot = <T>(value: T, forbidden: string[]): T => {
  const needles = forbidden.map((f) => f.trim().toLowerCase()).filter((f) => f.length >= 4);
  if (needles.length === 0) return value;
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") {
      const low = v.toLowerCase();
      return needles.some((n) => low.includes(n)) ? (key === "model" ? "other" : "") : v;
    }
    if (Array.isArray(v)) return v.map((item) => walk(item));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k)]));
    return v;
  };
  return walk(value) as T;
};
