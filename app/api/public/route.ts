import { loadConfig } from "@/lib/config";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { getPublicSnapshot } from "@/lib/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const config = loadConfig();
  const limited = rateLimit(clientKey(request.headers, config.trustProxy), config.rateLimitPerMinute);
  if (!limited.ok) {
    return Response.json({ error: "too many requests" }, { status: 429, headers: { "Retry-After": String(limited.retryAfter) } });
  }
  try {
    const snapshot = await getPublicSnapshot();
    return Response.json(snapshot, {
      headers: { "Cache-Control": `public, max-age=${Math.min(30, config.cacheSeconds)}, stale-while-revalidate=${config.cacheSeconds}` },
    });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}
