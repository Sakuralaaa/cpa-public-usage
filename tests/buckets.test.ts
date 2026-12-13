import { describe, expect, it } from "vitest";
import { bucketLabel, bucketStarts, fillBuckets, safeTimeZone } from "@/lib/buckets";
import type { UsageRange } from "@/lib/types";

const H = 3_600_000;
const range = (points: UsageRange["points"]): UsageRange => ({ requests: 2, tokens: 45, cost: 0, successRate: 1, points, models: [] });

describe("chart buckets", () => {
  it("validates the zone and never echoes junk", () => {
    expect(safeTimeZone("Asia/Shanghai")).toBe("Asia/Shanghai");
    expect(safeTimeZone("http://evil.example")).toBe("UTC");
    expect(safeTimeZone("Not/AZone")).toBe("UTC");
    expect(safeTimeZone(undefined)).toBe("UTC");
  });

  it("zero-fills 24 hourly buckets aligned in the zone, last one containing now", () => {
    const now = Date.UTC(2026, 11, 13, 6, 52); // 14:52 Asia/Shanghai
    const filled = fillBuckets(range([{ t: Date.UTC(2026, 11, 13, 5, 0), requests: 2, tokens: 45, cost: 0 }]), {
      now,
      count: 24,
      granularity: "hour",
      timeZone: "Asia/Shanghai",
    });
    expect(filled.points).toHaveLength(24);
    expect(filled.points.at(-1)!.t).toBe(Date.UTC(2026, 11, 13, 6, 0));
    expect(filled.points.filter((p) => p.tokens > 0)).toHaveLength(1);
    expect(bucketLabel(filled.points.find((p) => p.tokens > 0)!.t, "hour", "Asia/Shanghai", "zh")).toBe("13:00");
    const labels = new Set(filled.points.map((p) => bucketLabel(p.t, "hour", "Asia/Shanghai", "zh")));
    expect(labels.size).toBe(24);
    expect(filled.requests).toBe(2);
  });

  it("builds 7 and 30 local days and folds UTC-aligned points into the right local day", () => {
    const now = Date.UTC(2026, 11, 13, 6, 52);
    const days7 = bucketStarts(now, 7, "day", "Asia/Shanghai");
    expect(days7).toHaveLength(7);
    expect(days7.at(-1)).toBe(Date.UTC(2026, 11, 12, 16, 0)); // 13 Dec 00:00 +08:00
    expect(days7.map((t) => bucketLabel(t, "day", "Asia/Shanghai", "zh"))).toEqual(["12/7", "12/8", "12/9", "12/10", "12/11", "12/12", "12/13"]);
    const filled = fillBuckets(
      range([
        { t: Date.UTC(2026, 11, 13, 0, 0), requests: 1, tokens: 10, cost: 0.1 },
        { t: Date.UTC(2026, 11, 13, 3, 0), requests: 1, tokens: 35, cost: 0.2 },
        { t: Date.UTC(2026, 10, 1, 0, 0), requests: 9, tokens: 9, cost: 9 },
      ]),
      { now, count: 7, granularity: "day", timeZone: "Asia/Shanghai" },
    );
    expect(filled.points.at(-1)).toMatchObject({ requests: 2, tokens: 45, cost: 0.3 });
    expect(filled.points.slice(0, 6).every((p) => p.tokens === 0)).toBe(true);
    expect(bucketStarts(now, 30, "day", "Asia/Shanghai")).toHaveLength(30);
  });

  it("handles DST zones without duplicate or missing hours", () => {
    const now = Date.UTC(2026, 2, 8, 15, 30); // US spring-forward day
    const starts = bucketStarts(now, 24, "hour", "America/New_York");
    expect(new Set(starts).size).toBe(24);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBe(H);
  });

  it("keeps cost null when cost is hidden", () => {
    const filled = fillBuckets({ ...range([]), cost: null }, { now: Date.now(), count: 7, granularity: "day", timeZone: "UTC" });
    expect(filled.points.every((p) => p.cost === null)).toBe(true);
  });
});
