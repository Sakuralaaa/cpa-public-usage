// Origin-anonymity guarantees: nothing that identifies the upstream CPA / CPAMP deployment may reach
// a client, and the public endpoint can never be used as a proxy into it.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assembleSnapshot, looksLikeLocation, safeProviderType, scrubSnapshot, type RawAccount } from "@/lib/publicize";
import { loadConfig, upstreamIdentifiers } from "@/lib/config";
import authFiles from "./fixtures/auth-files.json";
import codexUsage from "./fixtures/codex-usage.json";
import analytics from "./fixtures/cpamp-analytics.json";

const CANARY_CPA = "http://canary-host-9f3a:8317/cpa-prefix";
const CANARY_CPAMP = "https://canary-cpamp-7c1e.example.net:18317";
const CANARY_KEYS = ["canary-mgmt-key-5b2d", "canary-admin-key-e81f"];
const FORBIDDEN = [
  "canary-host-9f3a",
  "canary-cpamp-7c1e",
  "example.net",
  ":8317",
  ":18317",
  "cpa-prefix",
  "10.13.37.42",
  "/v0/management",
  "management",
  "api-call",
  "auth-files",
  "monitoring/analytics",
  "CLIProxyAPI",
  "CPAMP/9.9.9",
  "cpamp-version",
  ...CANARY_KEYS,
];

const assertNoOrigin = (text: string) => {
  const low = text.toLowerCase();
  for (const token of FORBIDDEN) expect(low, `leaked ${token}`).not.toContain(token.toLowerCase());
};

describe("location detector", () => {
  it("flags URLs, hosts, IPs, ports, paths and management routes", () => {
    for (const bad of [
      "http://x",
      "canary-host-9f3a.lan",
      "api.example.com/gpt-4o",
      "10.0.0.5",
      "fe80::1",
      "2001:db8:0:0:0:0:2:1",
      "gpt-4o:8317",
      "localhost",
      "/v0/management/auth-files",
      "/root/.cli-proxy-api/a.json",
      "user@example.com",
      "proxy.internal",
    ])
      expect(looksLikeLocation(bad), bad).toBe(true);
  });

  it("keeps ordinary model and provider names", () => {
    for (const ok of [
      "gpt-5.2-codex",
      "claude-opus-4-6",
      "gemini-2.5-pro",
      "gemini-3-flash",
      "claude-3.5-sonnet",
      "qwen3-coder:480b",
      "kimi-k2:free",
      "deepseek-v3.1",
      "openrouter/anthropic/claude-sonnet-4",
      "o3",
    ])
      expect(looksLikeLocation(ok), ok).toBe(false);
  });

  it("collapses unsafe provider types", () => {
    expect(safeProviderType("qwen")).toBe("qwen");
    expect(safeProviderType("my.host.com")).toBe("other");
    expect(safeProviderType("http://x")).toBe("other");
    expect(safeProviderType("a@b")).toBe("other");
  });
});

describe("final scrub", () => {
  it("blanks any string carrying a configured upstream identifier", () => {
    vi.stubEnv("CPA_BASE_URL", CANARY_CPA);
    vi.stubEnv("CPAMP_BASE_URL", CANARY_CPAMP);
    vi.stubEnv("CPA_MANAGEMENT_KEY", CANARY_KEYS[0]!);
    vi.stubEnv("CPAMP_ADMIN_KEY", CANARY_KEYS[1]!);
    const ids = upstreamIdentifiers(loadConfig());
    vi.unstubAllEnvs();
    expect(ids).toEqual(expect.arrayContaining(["canary-host-9f3a", "canary-host-9f3a:8317", ":8317", "/cpa-prefix", CANARY_KEYS[0]]));
    const scrubbed = scrubSnapshot(
      { title: "ok", models: [{ model: "CANARY-HOST-9F3A/gpt", tokens: 1 }], plan: `via ${CANARY_KEYS[0]}`, n: 8317 },
      ids,
    );
    expect(scrubbed).toEqual({ title: "ok", models: [{ model: "other", tokens: 1 }], plan: "", n: 8317 });
  });
});

describe("masked identities", () => {
  const raw = (row: Record<string, unknown>): RawAccount => ({
    row,
    provider: "codex",
    providerType: "codex",
    windows: [],
    plan: null,
    quota: "unavailable",
    updatedAt: null,
  });
  const build = (rows: Record<string, unknown>[]) =>
    assembleSnapshot({
      title: "t",
      cacheSeconds: 60,
      showCost: true,
      sources: { quota: "ok", usage: "off" },
      raws: rows.map(raw),
      maskMode: "alias",
      hideProviders: [],
      usage: null,
    });

  it("uses ordinal keys/aliases that do not depend on email, file name or auth_index", () => {
    const rows = authFiles.files.slice(0, 3) as Record<string, unknown>[];
    const a = build(rows);
    const b = build(rows.map((r, i) => ({ ...r, email: `other${i}@x.org`, name: `f${i}.json`, auth_index: `z${i}` })));
    expect(a.accounts.map((x) => [x.key, x.alias])).toEqual(b.accounts.map((x) => [x.key, x.alias]));
    expect(a.accounts.map((x) => x.key)).toEqual(["a1", "a2", "a3"]);
    for (const account of a.accounts) expect(Object.keys(account)).not.toContain("updatedAt");
  });
});

// ---------- end-to-end with canary upstream configuration ----------
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    statusText: `canary-host-9f3a says ${status}`,
    headers: { "Content-Type": "application/json", Server: "CPAMP/9.9.9", Via: "1.1 canary-host-9f3a", "X-Upstream": CANARY_CPA, ...headers },
  });

type Mode = "ok" | "hostile" | "down" | "redirect";
let mode: Mode = "ok";
const calls: { url: string; init?: RequestInit }[] = [];

const canaryFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  calls.push({ url, init });
  if (mode === "down") throw new TypeError(`fetch failed: connect ECONNREFUSED 10.13.37.42:8317 (${url})`);
  if (mode === "redirect") return new Response(null, { status: 302, headers: { Location: "http://10.13.37.42:8317/v0/management/" } });
  if (url.startsWith(CANARY_CPA)) {
    if (url.endsWith("/v0/management/auth-files")) {
      const files = authFiles.files.map((f) =>
        mode === "hostile" ? { ...f, type: f.type === "qwen" ? "canary-host-9f3a.lan" : f.type, label: CANARY_CPA, plan_type: "http://10.13.37.42" } : f,
      );
      return json({ files, version: "CLIProxyAPI v6.6.6", server: CANARY_CPA });
    }
    if (url.endsWith("/v0/management/api-call")) {
      if (mode === "hostile")
        return json({ status_code: 500, header: { Server: ["CPAMP/9.9.9"] }, body: `error at ${CANARY_CPA}/v0/management/api-call` });
      return json({ status_code: 200, header: {}, body: JSON.stringify(codexUsage) });
    }
  }
  if (url.startsWith(CANARY_CPAMP)) {
    if (mode === "hostile")
      return json({
        ...analytics,
        model_stats: [
          { model: "canary-host-9f3a/gpt-4o", calls: 1, total_tokens: 10 },
          { model: "10.13.37.42:8317", calls: 1, total_tokens: 10 },
          { model: "https://canary-cpamp-7c1e.example.net/x", calls: 1, total_tokens: 10 },
          { model: "gpt-5.2-codex", calls: 1, total_tokens: 10 },
        ],
        version: "cpamp-version 9.9.9",
      });
    return json(analytics);
  }
  return json({ error: "unexpected" }, 500);
});

describe("GET /api/public never reveals or proxies to the origin", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", canaryFetch);
    vi.stubEnv("CPA_BASE_URL", CANARY_CPA);
    vi.stubEnv("CPA_MANAGEMENT_KEY", CANARY_KEYS[0]!);
    vi.stubEnv("CPAMP_BASE_URL", CANARY_CPAMP);
    vi.stubEnv("CPAMP_ADMIN_KEY", CANARY_KEYS[1]!);
    globalThis.__cpaPublicUsage = undefined;
    calls.length = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const hit = async (url = "http://public.example/api/public") => {
    vi.resetModules();
    const { GET } = await import("@/app/api/public/route");
    const res = await GET(
      new Request(url, {
        headers: { "x-forwarded-for": `7.7.7.${Math.floor(Math.random() * 250)}`, "x-forwarded-host": "evil.example", "x-target": "http://evil.example" },
      }),
    );
    const headerDump = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");
    return { res, text: await res.text(), headerDump };
  };

  for (const m of ["ok", "hostile", "down", "redirect"] as Mode[]) {
    it(`leaks nothing when upstream is ${m}`, async () => {
      mode = m;
      const { res, text, headerDump } = await hit();
      expect(res.status).toBe(200);
      assertNoOrigin(text);
      assertNoOrigin(headerDump);
      for (const h of ["server", "via", "x-upstream", "location", "x-powered-by"]) expect(res.headers.get(h)).toBeNull();
      const body = JSON.parse(text);
      expect(Object.keys(body.sources)).toEqual(["quota", "usage"]);
      if (m === "down" || m === "redirect") expect(body.sources).toEqual({ quota: "error", usage: "error" });
      if (m === "hostile") {
        const models = body.usage["24h"].models.map((x: { model: string }) => x.model);
        expect(models).toEqual(expect.arrayContaining(["gpt-5.2-codex", "other"]));
      }
    });
  }

  it("calls only fixed upstream endpoints, with no redirects, timeouts, and nothing from the request", async () => {
    mode = "ok";
    await hit("http://public.example/api/public?url=http://evil.example&path=/v0/management/config&auth_index=x&provider=claude");
    expect(calls.length).toBeGreaterThan(0);
    const allowed = [
      `${CANARY_CPA}/v0/management/auth-files`,
      `${CANARY_CPA}/v0/management/api-call`,
      `${CANARY_CPAMP}/v0/management/monitoring/analytics`,
    ];
    for (const { url, init } of calls) {
      expect(allowed).toContain(url);
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const dump = `${url} ${String(init?.body ?? "")} ${JSON.stringify(Object.fromEntries(new Headers(init?.headers).entries()))}`;
      expect(dump).not.toContain("evil.example");
      expect(dump).not.toContain("auth_index=x");
    }
    // api-call targets are the hard-coded provider endpoints only
    const targets = calls.filter((c) => c.url.endsWith("/api-call")).map((c) => JSON.parse(String(c.init?.body)).url);
    for (const t of targets)
      expect([
        "https://chatgpt.com/backend-api/wham/usage",
        "https://api.anthropic.com/api/oauth/usage",
        "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota",
        "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      ]).toContain(t);
  });

  it("serves repeated requests from cache instead of hitting the origin", async () => {
    mode = "ok";
    vi.resetModules();
    const { GET } = await import("@/app/api/public/route");
    const req = (i: number) => new Request("http://public.example/api/public", { headers: { "x-forwarded-for": `8.8.8.${i}` } });
    await Promise.all(Array.from({ length: 20 }, (_, i) => GET(req(i))));
    const first = calls.length;
    await Promise.all(Array.from({ length: 20 }, (_, i) => GET(req(i + 100))));
    expect(calls.filter((c) => c.url.endsWith("/auth-files"))).toHaveLength(1);
    expect(calls.length).toBe(first);
  });

  it("maps internal failures to a generic 503", async () => {
    vi.resetModules();
    vi.doMock("@/lib/service", () => ({
      getPublicSnapshot: async () => {
        throw new Error(`boom ${CANARY_CPA}`);
      },
    }));
    const { GET } = await import("@/app/api/public/route");
    const res = await GET(new Request("http://public.example/api/public", { headers: { "x-forwarded-for": "6.6.6.6" } }));
    vi.doUnmock("@/lib/service");
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "unavailable" });
    assertNoOrigin(text);
  });
});

// ---------- static guarantees on the source tree ----------
const ROOT = join(__dirname, "..");
const sourceFiles = (dir: string): string[] =>
  readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name);
    return statSync(join(ROOT, rel)).isDirectory() ? sourceFiles(rel) : /\.(ts|tsx|mjs|js)$/.test(name) ? [rel] : [];
  });

describe("source tree", () => {
  const files = [...sourceFiles("app"), ...sourceFiles("lib"), "next.config.ts"];

  it("never uses NEXT_PUBLIC_ env vars", () => {
    for (const f of files) expect(readFileSync(join(ROOT, f), "utf8"), f).not.toMatch(/NEXT_PUBLIC_/);
  });

  it("keeps upstream config and clients server-only", () => {
    for (const f of ["lib/config.ts", "lib/upstream.ts", "lib/service.ts"])
      expect(readFileSync(join(ROOT, f), "utf8"), f).toMatch(/^import "server-only";/m);
    for (const f of files.filter((f) => /^\s*["']use client["']/.test(readFileSync(join(ROOT, f), "utf8")))) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src, f).not.toMatch(/@\/lib\/(config|upstream|service|publicize|normalize)["']/);
      expect(src, f).not.toMatch(/process\.env/);
    }
  });

  it("disables source maps, x-powered-by, rewrites and remote images", () => {
    const cfg = readFileSync(join(ROOT, "next.config.ts"), "utf8");
    expect(cfg).toMatch(/poweredByHeader:\s*false/);
    expect(cfg).toMatch(/productionBrowserSourceMaps:\s*false/);
    expect(cfg).not.toMatch(/(rewrites|redirects)\s*\(/);
    for (const f of ["middleware.ts", "proxy.ts", "app/middleware.ts", "app/proxy.ts"]) expect(() => statSync(join(ROOT, f)), f).toThrow();
    expect(cfg).toMatch(/remotePatterns:\s*\[\]/);
  });

  it("exposes only the expected routes", () => {
    const routes = sourceFiles("app").filter((f) => /(route|page)\.tsx?$/.test(f)).sort();
    expect(routes).toEqual(["app/api/health/route.ts", "app/api/public/route.ts", "app/page.tsx"]);
  });
});
