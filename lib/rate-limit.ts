// Minimal fixed-window, per-IP limiter (in memory). Enough to stop casual hammering of /api/public.
const hits = new Map<string, { count: number; resetAt: number }>();

export const rateLimit = (key: string, limit: number, windowMs = 60_000, now = Date.now()) => {
  const entry = hits.get(key);
  if (!entry || now >= entry.resetAt) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    if (hits.size > 10_000) for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k);
    return { ok: true, retryAfter: 0 };
  }
  entry.count += 1;
  return { ok: entry.count <= limit, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
};

export const clientKey = (headers: Headers, trustProxy: boolean) => {
  if (trustProxy) {
    const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
    const real = headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  return "direct";
};
