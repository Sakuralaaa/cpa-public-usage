// Fixed, zero-filled chart buckets aligned to the configured display time zone.
// Pure functions shared by the server (bucketing) and the client (labels), so SSR and hydration agree.
import type { UsagePoint, UsageRange } from "./types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Returns a valid IANA zone or "UTC" (never throws, never echoes arbitrary input). */
export const safeTimeZone = (zone: string | undefined | null) => {
  const z = (zone ?? "").trim();
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(z)) return "UTC";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: z }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
};

const partsCache = new Map<string, Intl.DateTimeFormat>();
const partsFormatter = (timeZone: string) => {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    partsCache.set(timeZone, f);
  }
  return f;
};

/** Wall-clock fields of `ms` in `timeZone`. */
export const zonedParts = (ms: number, timeZone: string) => {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(timeZone).formatToParts(new Date(ms))) if (p.type !== "literal") out[p.type] = Number(p.value);
  return { year: out.year!, month: out.month!, day: out.day!, hour: out.hour! % 24, minute: out.minute! };
};

/** Offset (ms) of `timeZone` from UTC at instant `ms`. */
const offsetAt = (ms: number, timeZone: string) => {
  const p = zonedParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60_000) * 60_000;
};

/** The instant of local wall time (y, m, d, h) in `timeZone`. */
const zonedInstant = (y: number, m: number, d: number, h: number, timeZone: string) => {
  const guess = Date.UTC(y, m - 1, d, h);
  const first = guess - offsetAt(guess, timeZone);
  return guess - offsetAt(first, timeZone);
};

export type Granularity = "hour" | "day";

/** Start instants of the last `count` local hours/days, oldest first, the last one containing `now`. */
export const bucketStarts = (now: number, count: number, granularity: Granularity, timeZone: string) => {
  const p = zonedParts(now, timeZone);
  const starts: number[] = [];
  // Hours step in real time from the current local hour, so DST jumps never duplicate or skip a bar.
  const thisHour = zonedInstant(p.year, p.month, p.day, p.hour, timeZone);
  for (let i = count - 1; i >= 0; i--) {
    if (granularity === "hour") starts.push(thisHour - i * HOUR);
    else {
      // Date.UTC normalises negative days, so walking back across month ends is safe.
      const wall = new Date(Date.UTC(p.year, p.month - 1, p.day - i));
      starts.push(zonedInstant(wall.getUTCFullYear(), wall.getUTCMonth() + 1, wall.getUTCDate(), 0, timeZone));
    }
  }
  return starts;
};

/**
 * Re-buckets whatever timeline the upstream returned into exactly `count` buckets aligned in
 * `timeZone`, zero-filling the gaps. Points outside the window are dropped from the chart only;
 * the range totals (requests/tokens/cost) are left as reported.
 */
export const fillBuckets = (
  range: UsageRange,
  options: { now: number; count: number; granularity: Granularity; timeZone: string },
): UsageRange => {
  const { now, count, granularity, timeZone } = options;
  const starts = bucketStarts(now, count, granularity, timeZone);
  const withCost = range.cost !== null || range.points.some((p) => p.cost !== null);
  const last = starts[starts.length - 1]!;
  const end = granularity === "hour" ? last + HOUR : bucketStarts(last + 36 * HOUR, 1, "day", timeZone)[0]!;
  const indexOf = (t: number) => {
    if (!(t >= starts[0]! && t < end)) return undefined;
    let i = starts.length - 1;
    while (i > 0 && starts[i]! > t) i--;
    return i;
  };
  const points: UsagePoint[] = starts.map((t) => ({ t, requests: 0, tokens: 0, cost: withCost ? 0 : null }));
  for (const p of range.points) {
    const i = indexOf(p.t);
    if (i === undefined) continue;
    const b = points[i]!;
    b.requests += p.requests;
    b.tokens += p.tokens;
    if (b.cost !== null) b.cost = Math.round((b.cost + (p.cost ?? 0)) * 10000) / 10000;
  }
  return { ...range, points };
};

/** Earliest instant the chart needs for a range, so the upstream query covers the first local bucket. */
export const rangeStart = (now: number, count: number, granularity: Granularity, timeZone: string) =>
  bucketStarts(now, count, granularity, timeZone)[0] ?? now - count * (granularity === "hour" ? HOUR : DAY);

/** Axis/tooltip label of a bucket, identical on server and client for the same zone. */
export const bucketLabel = (ms: number, granularity: Granularity, timeZone: string, lang: "zh" | "en", long = false) => {
  const p = zonedParts(ms, timeZone);
  if (granularity === "hour") {
    const hh = `${String(p.hour).padStart(2, "0")}:00`;
    if (!long) return hh;
    const next = `${String((p.hour + 1) % 24).padStart(2, "0")}:00`;
    return lang === "zh" ? `${p.month}月${p.day}日 ${hh}–${next}` : `${MONTHS[p.month - 1]} ${p.day}, ${hh}–${next}`;
  }
  if (lang === "zh") return long ? `${p.month}月${p.day}日` : `${p.month}/${p.day}`;
  return `${MONTHS[p.month - 1]} ${p.day}`;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
