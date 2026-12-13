// Public, desensitized shapes. Only these types ever leave the server via /api/public.

export type ProviderId = "codex" | "claude" | "gemini-cli" | "antigravity" | "other";

export type QuotaWindow = {
  /** Stable id such as "five-hour", "weekly", "weekly-scoped-opus". */
  id: string;
  /** Short label key; the UI translates known ids and falls back to `label`. */
  label: string;
  remainingPercent: number;
  usedPercent: number;
  resetsAt: string | null;
  durationMinutes: number | null;
  /** Model-scoped windows bind only some models and never drive the pool headline. */
  scoped?: boolean;
};

export type AccountStatus = "ok" | "exhausted" | "logged-out" | "stale" | "disabled" | "unsupported" | "unknown";

export type PublicAccount = {
  /** Opaque per-snapshot id (index based), never derived from file names or emails. */
  key: string;
  provider: ProviderId;
  /** Provider type as CPA reports it, only meaningful for provider "other" (e.g. "qwen"). */
  providerType: string;
  alias: string;
  plan: string | null;
  status: AccountStatus;
  windows: QuotaWindow[];
};

export type ProviderPool = {
  provider: ProviderId;
  providerType: string;
  total: number;
  available: number;
  /** Average remaining % of each usable account's headline window, null when unknown. */
  remainingPercent: number | null;
  /** Soonest reset among exhausted headline windows. */
  nextResetAt: string | null;
  supported: boolean;
};

export type UsagePoint = { t: number; requests: number; tokens: number; cost: number | null };
export type UsageModel = { model: string; requests: number; tokens: number; cost: number | null };
export type UsageRange = {
  requests: number;
  tokens: number;
  cost: number | null;
  successRate: number | null;
  points: UsagePoint[];
  models: UsageModel[];
};

export type PublicSnapshot = {
  generatedAt: string;
  title: string;
  /** IANA display zone for chart buckets and labels (validated, e.g. "Asia/Shanghai"). */
  timeZone: string;
  /** Neutral source health flags; never names, URLs or versions of the upstream services. */
  sources: { quota: "ok" | "error" | "off"; usage: "ok" | "error" | "off" };
  pools: ProviderPool[];
  accounts: PublicAccount[];
  usage: { "24h": UsageRange; "7d": UsageRange; "30d": UsageRange } | null;
  showCost: boolean;
  cacheSeconds: number;
};
