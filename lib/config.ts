import "server-only";
// All configuration comes from environment variables and stays server-side.

const num = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

const bool = (value: string | undefined, fallback: boolean) => {
  if (value === undefined || value.trim() === "") return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
};

const trimSlash = (value: string | undefined) => (value ?? "").trim().replace(/\/+$/, "");

export type Config = ReturnType<typeof loadConfig>;

export const loadConfig = (env: NodeJS.ProcessEnv = process.env) => ({
  cpaBaseUrl: trimSlash(env.CPA_BASE_URL),
  cpaManagementKey: (env.CPA_MANAGEMENT_KEY ?? "").trim(),
  cpampBaseUrl: trimSlash(env.CPAMP_BASE_URL),
  cpampAdminKey: (env.CPAMP_ADMIN_KEY ?? "").trim(),
  siteTitle: (env.SITE_TITLE ?? "").trim() || "服务状态",
  maskMode: (env.MASK_MODE ?? "alias").trim().toLowerCase() === "partial" ? ("partial" as const) : ("alias" as const),
  cacheSeconds: Math.max(10, num(env.CACHE_TTL_SECONDS, 60)),
  hideCost: bool(env.HIDE_COST, false),
  hideProviders: list(env.HIDE_PROVIDERS),
  timeZone: (env.TIME_ZONE ?? env.TZ ?? "Asia/Shanghai").trim() || "Asia/Shanghai",
  rateLimitPerMinute: Math.max(1, num(env.RATE_LIMIT_PER_MINUTE, 60)),
  trustProxy: bool(env.TRUST_PROXY, true),
  claudeCliVersion: (env.CLAUDE_CLI_VERSION ?? "").trim() || "2.1.283",
});

/** Every value that identifies the origin deployment. None of these may ever reach a client. */
export const upstreamIdentifiers = (config: Config): string[] => {
  const out = new Set<string>();
  for (const base of [config.cpaBaseUrl, config.cpampBaseUrl]) {
    if (!base) continue;
    out.add(base);
    try {
      const url = new URL(base);
      out.add(url.host);
      out.add(url.hostname.replace(/^\[|\]$/g, ""));
      if (url.port) out.add(`:${url.port}`);
      if (url.pathname && url.pathname !== "/") out.add(url.pathname);
    } catch {
      /* invalid URL: the raw string is already listed */
    }
  }
  for (const key of [config.cpaManagementKey, config.cpampAdminKey]) if (key) out.add(key);
  return [...out];
};
