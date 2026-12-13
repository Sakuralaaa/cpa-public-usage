import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assembleSnapshot, maskAccount, type RawAccount } from "@/lib/publicize";
import { normalizeClaudeUsage, normalizeCodexUsage } from "@/lib/normalize";
import authFiles from "./fixtures/auth-files.json";
import codexUsage from "./fixtures/codex-usage.json";
import codexExhausted from "./fixtures/codex-usage-exhausted.json";
import claudeUsage from "./fixtures/claude-usage.json";
import geminiQuota from "./fixtures/gemini-quota.json";
import antigravity from "./fixtures/antigravity-models.json";
import analytics from "./fixtures/cpamp-analytics.json";

/** Every sensitive string present in the fixtures. None may appear in public output. */
const SECRETS = [
  ...authFiles.files.flatMap((f) => [f.email, f.name, f.auth_index, f.path, f.label]),
  ...authFiles.files.flatMap((f) => (f.id_token ? [f.id_token.chatgpt_account_id] : [])),
  "my-proj-123",
  "heidi-proj-77",
  "sk-live-abcdef0123456789",
  "secret-user@example.com",
  "mock-mgmt-key",
  "mock-admin-key",
  "invalid_grant",
  "refresh token",
  "/root/",
];

const assertClean = (text: string) => {
  for (const secret of SECRETS) expect(text, `leaked ${secret}`).not.toContain(secret);
  expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/); // no email at all
  expect(text).not.toMatch(/\.json/);
  expect(text).not.toMatch(/auth_index|status_message|access_token|id_token|api_key/);
};

const raw = (i: number, windows: RawAccount["windows"], quota: RawAccount["quota"] = "fresh"): RawAccount => {
  const row = authFiles.files[i]! as Record<string, unknown>;
  const type = String(row.type);
  const provider = type === "gemini-cli" ? "gemini-cli" : (["codex", "claude", "antigravity"].includes(type) ? type : "other") as RawAccount["provider"];
  return { row, provider, providerType: type, windows, plan: "plus", quota, updatedAt: "2026-12-13T06:00:00.000Z" };
};

describe("desensitizer", () => {
  it("masks accounts as aliases or partial mailboxes only", () => {
    const row = authFiles.files[0]!;
    expect(maskAccount("alias", "codex", "codex", 0, row)).toBe("Codex #1");
    expect(maskAccount("partial", "codex", "codex", 0, row)).toBe("al***@");
    expect(maskAccount("partial", "other", "qwen", 2, {})).toBe("Qwen #3");
  });

  it("builds pools and statuses without leaking anything", () => {
    for (const maskMode of ["alias", "partial"] as const) {
      const snapshot = assembleSnapshot({
        title: "状态",
        cacheSeconds: 60,
        showCost: true,
        sources: { quota: "ok", usage: "ok" },
        maskMode,
        hideProviders: [],
        usage: null,
        raws: [
          raw(0, normalizeCodexUsage(codexUsage).windows),
          raw(1, normalizeCodexUsage(codexUsage).windows),
          raw(2, [], "unavailable"),
          raw(3, normalizeCodexUsage(codexExhausted).windows),
          raw(4, normalizeClaudeUsage(claudeUsage)),
          raw(8, [], "unsupported"),
          raw(9, [], "unavailable"),
        ],
      });
      assertClean(JSON.stringify(snapshot));
      const codex = snapshot.pools.find((p) => p.provider === "codex")!;
      expect(codex.total).toBe(4); // disabled excluded
      expect(codex.available).toBe(2);
      expect(codex.remainingPercent).toBeCloseTo((53 + 53 + 0) / 3, 0);
      expect(codex.nextResetAt).not.toBeNull();
      const statuses = snapshot.accounts.map((a) => [a.provider, a.status]);
      expect(statuses).toContainEqual(["codex", "logged-out"]);
      expect(statuses).toContainEqual(["codex", "exhausted"]);
      expect(statuses).toContainEqual(["codex", "disabled"]);
      expect(statuses).toContainEqual(["other", "unsupported"]);
      const qwen = snapshot.pools.find((p) => p.providerType === "qwen")!;
      expect(qwen.supported).toBe(false);
      expect(qwen.remainingPercent).toBeNull();
    }
  });

  it("honours HIDE_PROVIDERS", () => {
    const snapshot = assembleSnapshot({
      title: "x", cacheSeconds: 60, showCost: false, sources: { quota: "ok", usage: "off" }, maskMode: "alias",
      hideProviders: ["qwen", "claude"], usage: null,
      raws: [raw(0, []), raw(4, []), raw(8, [], "unsupported")],
    });
    expect(snapshot.accounts.map((a) => a.provider)).toEqual(["codex"]);
  });
});

// ---------- end-to-end: GET /api/public with mocked upstreams ----------
const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const auth = new Headers(init?.headers).get("authorization");
  if (url.startsWith("http://cpa.test")) {
    if (auth !== "Bearer mock-mgmt-key") return respond({ error: "unauthorized" }, 401);
    if (url.endsWith("/v0/management/auth-files")) return respond(authFiles);
    if (url.endsWith("/v0/management/api-call")) {
      const body = JSON.parse(String(init?.body));
      const map: Record<string, unknown> = {
        "wham/usage": body.auth_index === "d4e5f60718293041" ? codexExhausted : codexUsage,
        "oauth/usage": claudeUsage,
        retrieveUserQuota: geminiQuota,
        fetchAvailableModels: antigravity,
      };
      const key = Object.keys(map).find((k) => String(body.url).includes(k));
      if (!key || body.auth_index === "c3d4e5f607182930")
        return respond({ status_code: 401, header: {}, body: '{"error":"carol@example.org invalid_grant"}' });
      return respond({ status_code: 200, header: {}, body: JSON.stringify(map[key]) });
    }
  }
  if (url.startsWith("http://cpamp.test")) {
    if (auth !== "Bearer mock-admin-key") return respond({ error: "invalid admin key" }, 401);
    return respond(analytics);
  }
  return respond({ error: "unexpected" }, 500);
});

describe("GET /api/public", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fakeFetch);
    vi.stubEnv("CPA_BASE_URL", "http://cpa.test");
    vi.stubEnv("CPA_MANAGEMENT_KEY", "mock-mgmt-key");
    vi.stubEnv("CPAMP_BASE_URL", "http://cpamp.test");
    vi.stubEnv("CPAMP_ADMIN_KEY", "mock-admin-key");
    globalThis.__cpaPublicUsage = undefined;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns only the whitelisted, desensitized snapshot", async () => {
    vi.resetModules();
    const { GET } = await import("@/app/api/public/route");
    const res = await GET(new Request("http://localhost/api/public", { headers: { "x-forwarded-for": "1.2.3.4" } }));
    expect(res.status).toBe(200);
    const text = await res.text();
    assertClean(text);
    const json = JSON.parse(text);
    expect(Object.keys(json).sort()).toEqual(["accounts", "cacheSeconds", "generatedAt", "pools", "showCost", "sources", "timeZone", "title", "usage"]);
    expect(json.sources).toEqual({ quota: "ok", usage: "ok" });
    expect(json.accounts).toHaveLength(10);
    for (const account of json.accounts)
      expect(Object.keys(account).sort()).toEqual(["alias", "key", "plan", "provider", "providerType", "status", "windows"]);
    expect(json.usage["24h"].models.map((m: { model: string }) => m.model)).not.toContain("secret-user@example.com");
    // the upstream call carried the $TOKEN$ placeholder, never a real token
    const apiCalls = fakeFetch.mock.calls.filter(([u]) => String(u).endsWith("/api-call"));
    expect(apiCalls.length).toBeGreaterThan(0);
    for (const [, init] of apiCalls) expect(JSON.parse(String(init?.body)).header.Authorization).toBe("Bearer $TOKEN$");
  });

  it("rate limits a single client", async () => {
    vi.stubEnv("RATE_LIMIT_PER_MINUTE", "2");
    vi.resetModules();
    const { GET } = await import("@/app/api/public/route");
    const req = () => new Request("http://localhost/api/public", { headers: { "x-forwarded-for": "9.9.9.9" } });
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req())).status).toBe(200);
    expect((await GET(req())).status).toBe(429);
  });
});
