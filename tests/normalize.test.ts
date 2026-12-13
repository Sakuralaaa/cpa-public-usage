import { describe, expect, it } from "vitest";
import {
  codexSignalsFallback,
  isLoggedOut,
  normalizeAntigravityModels,
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizeGeminiCliQuota,
} from "@/lib/normalize";
import { normalizeAnalytics } from "@/lib/publicize";
import authFiles from "./fixtures/auth-files.json";
import codexUsage from "./fixtures/codex-usage.json";
import claudeUsage from "./fixtures/claude-usage.json";
import geminiQuota from "./fixtures/gemini-quota.json";
import antigravity from "./fixtures/antigravity-models.json";
import analytics from "./fixtures/cpamp-analytics.json";

const NOW = Date.parse("2026-12-13T06:00:00Z");

describe("codex", () => {
  it("reads 5h and weekly windows from wham/usage", () => {
    const { windows, plan } = normalizeCodexUsage(codexUsage, NOW);
    expect(plan).toBe("plus");
    expect(windows.map((w) => [w.id, w.label, w.remainingPercent, w.durationMinutes])).toEqual([
      ["five-hour", "5h", 78, 300],
      ["weekly", "weekly", 53, 10080],
    ]);
    expect(windows[0]!.resetsAt).toBe(new Date(NOW + 7380_000).toISOString());
  });
  it("falls back to CPA observed quota headers", () => {
    const windows = codexSignalsFallback(authFiles.files[0]!.quota);
    expect(windows.map((w) => [w.id, w.remainingPercent])).toEqual([
      ["five-hour", 62],
      ["weekly", 39],
    ]);
    expect(windows[0]!.resetsAt).toBe(new Date(1797136800 * 1000).toISOString());
  });
  it("returns nothing for garbage", () => {
    expect(normalizeCodexUsage(null).windows).toEqual([]);
    expect(normalizeCodexUsage({ rate_limit: "x" }).windows).toEqual([]);
  });
});

describe("claude", () => {
  it("reads 5h, weekly and model-scoped windows, hides fable, dedupes opus", () => {
    const windows = normalizeClaudeUsage(claudeUsage);
    expect(windows.map((w) => [w.id, w.remainingPercent, !!w.scoped])).toEqual([
      ["five-hour", 69, false],
      ["weekly", 46, false],
      ["weekly-scoped-opus", 88, true],
    ]);
  });
});

describe("gemini-cli / antigravity", () => {
  it("groups gemini buckets by family taking the lowest remaining", () => {
    const windows = normalizeGeminiCliQuota(geminiQuota);
    expect(windows.map((w) => [w.label, w.remainingPercent])).toEqual([
      ["Pro", 83],
      ["Flash", 97],
      ["Flash Lite", 100],
    ]);
  });
  it("groups antigravity models", () => {
    const windows = normalizeAntigravityModels(antigravity);
    expect(windows.map((w) => [w.label, w.remainingPercent])).toEqual([
      ["Claude", 40],
      ["Gemini Pro", 75],
      ["Gemini Flash", 100],
    ]);
  });
});

describe("login state", () => {
  it("detects revoked refresh tokens and requires_sign_in", () => {
    expect(isLoggedOut(authFiles.files[2]!)).toBe(true);
    expect(isLoggedOut(authFiles.files[0]!)).toBe(false);
    expect(isLoggedOut({ requires_sign_in: true })).toBe(true);
    expect(isLoggedOut({ status: "error", status_message: "quota exceeded" })).toBe(false);
  });
});

describe("cpamp analytics", () => {
  it("normalizes summary, timeline and models", () => {
    const range = normalizeAnalytics(analytics, true, 6);
    expect(range.requests).toBe(1520);
    expect(range.tokens).toBe(32000000);
    expect(range.cost).toBe(41.24);
    expect(range.successRate).toBeCloseTo(0.9855);
    expect(range.points).toHaveLength(2);
    expect(range.models.map((m) => m.model)).toEqual(["gpt-5.2-codex", "claude-opus-4-6", "gemini-3-pro", "other"]);
  });
  it("drops cost when hidden and folds the tail into other", () => {
    const range = normalizeAnalytics(analytics, false, 2);
    expect(range.cost).toBeNull();
    expect(range.points.every((p) => p.cost === null)).toBe(true);
    expect(range.models.map((m) => m.model)).toEqual(["gpt-5.2-codex", "claude-opus-4-6", "other"]);
    expect(range.models.every((m) => m.cost === null)).toBe(true);
  });
});
