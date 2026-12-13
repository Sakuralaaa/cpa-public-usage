import "server-only";
// Thin HTTP clients for CPA (management API) and CPAMP (Manager Server).
// Error messages produced here are internal only and never reach /api/public.
import type { Config } from "./config";

export class RateLimitedError extends Error {
  readonly retryAfterMs: number | null;
  constructor(retryAfter: string | null) {
    super("rate limited");
    const seconds = Number(retryAfter);
    this.retryAfterMs = retryAfter !== null && Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : null;
  }
}

export class UpstreamError extends Error {
  readonly status: number;
  constructor(status: number, message = `upstream ${status}`) {
    super(message);
    this.status = status;
  }
}

/** Upper bound for an upstream JSON body; anything bigger is treated as an error. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

// Fixed endpoints only: the path is a constant at every call site, the base URL comes from server env,
// and nothing from the incoming public request (URL, query, headers) is ever passed in.
const request = async (url: string, init: RequestInit & { timeoutMs?: number }) => {
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    redirect: "error", // never follow a Location header
    credentials: "omit",
    signal: AbortSignal.timeout(init.timeoutMs ?? 20_000),
    headers: { Accept: "application/json", "User-Agent": "cpa-public-usage/0.1", ...(init.headers ?? {}) },
  });
  if (response.status === 429) throw new RateLimitedError(response.headers.get("retry-after"));
  if (!response.ok) throw new UpstreamError(response.status);
  const text = await response.text();
  if (text.length > MAX_BODY_BYTES) throw new UpstreamError(502, "upstream body too large");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UpstreamError(502, "invalid upstream json");
  }
};

/** Where management calls go: CPA directly, or through CPAMP's authenticated /v0/management proxy. */
export type ManagementTarget = { baseUrl: string; key: string; via: "cpa" | "cpamp" };

export const managementTarget = (config: Config): ManagementTarget | null => {
  if (config.cpaBaseUrl && config.cpaManagementKey)
    return { baseUrl: config.cpaBaseUrl, key: config.cpaManagementKey, via: "cpa" };
  if (config.cpampBaseUrl && config.cpampAdminKey)
    return { baseUrl: config.cpampBaseUrl, key: config.cpampAdminKey, via: "cpamp" };
  return null;
};

export const fetchAuthFiles = async (target: ManagementTarget): Promise<unknown[]> => {
  const payload = await request(`${target.baseUrl}/v0/management/auth-files`, {
    headers: { Authorization: `Bearer ${target.key}` },
  });
  const files = (payload as { files?: unknown }).files;
  return Array.isArray(files) ? files : [];
};

export type ApiCall = {
  authIndex: string;
  method: "GET" | "POST";
  url: string;
  header: Record<string, string>;
  data?: string;
};

/**
 * POST /v0/management/api-call — CPA performs the request with the credential's own token
 * ($TOKEN$ is substituted server-side by CPA), so this sidecar never sees provider tokens
 * and does not need the auth directory mounted.
 */
export const managementApiCall = async (target: ManagementTarget, call: ApiCall): Promise<unknown> => {
  const payload = (await request(`${target.baseUrl}/v0/management/api-call`, {
    method: "POST",
    headers: { Authorization: `Bearer ${target.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      auth_index: call.authIndex,
      method: call.method,
      url: call.url,
      header: call.header,
      ...(call.data !== undefined ? { data: call.data } : {}),
    }),
    timeoutMs: 30_000,
  })) as { status_code?: number; body?: unknown; header?: Record<string, string[]> };
  const status = Number(payload.status_code ?? 0);
  if (status === 429) {
    const retry = payload.header?.["Retry-After"]?.[0] ?? payload.header?.["retry-after"]?.[0] ?? null;
    throw new RateLimitedError(retry);
  }
  if (status < 200 || status >= 300) throw new UpstreamError(status || 502);
  const body = payload.body;
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      throw new UpstreamError(502, "invalid upstream json");
    }
  }
  return body;
};

/** CPAMP: POST /v0/management/monitoring/analytics (Bearer CPAMP Admin Key). */
export const fetchCpampAnalytics = async (
  config: Config,
  fromMs: number,
  toMs: number,
  granularity: "hour" | "day",
): Promise<unknown> =>
  request(`${config.cpampBaseUrl}/v0/management/monitoring/analytics`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.cpampAdminKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from_ms: fromMs,
      to_ms: toMs,
      now_ms: toMs,
      time_zone: config.timeZone,
      include: { summary: true, timeline: true, model_stats: true, granularity },
    }),
    timeoutMs: 30_000,
  });
