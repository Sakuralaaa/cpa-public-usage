// Local mock of CPA (management API, :8317) and CPAMP Manager Server (:18317) for development
// and smoke tests. Shapes follow tests/fixtures (based on real CPA/CPAMP responses).
// Usage: node scripts/mock-upstreams.mjs   (keys: CPA "mock-mgmt-key", CPAMP "mock-admin-key")
// MOCK_SCENARIO=sparse → one Codex account, ~2 requests in one hour, one model (a fresh deployment).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixture = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../tests/fixtures/${name}`, import.meta.url)), "utf8"));
const CPA_KEY = process.env.MOCK_CPA_KEY ?? "mock-mgmt-key";
const CPAMP_KEY = process.env.MOCK_CPAMP_KEY ?? "mock-admin-key";
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const H = 3_600_000;
const SPARSE = process.env.MOCK_SCENARIO === "sparse";
const SPARSE_AUTH = {
  files: [
    {
      id: "codex-zoe@example.com-team.json", auth_index: "a1b2c3d4e5f60718", name: "codex-zoe@example.com-team.json", type: "codex", provider: "codex",
      label: "zoe@example.com", status: "active", disabled: false, unavailable: false, email: "zoe@example.com",
      path: "/root/.cli-proxy-api/codex-zoe@example.com-team.json", id_token: { chatgpt_account_id: "acc-sparse-secret", plan_type: "team" },
    },
  ],
};
// Real CPAMP returns only non-empty buckets; sparse data is a single bucket ~2 hours ago.
const sparseAnalytics = (body) => {
  const day = body.include?.granularity === "day";
  const t = Date.now() - 2 * H;
  const bucket = day ? t - (t % (24 * H)) : t - (t % H);
  const timeline = bucket >= body.from_ms ? [{ bucket_ms: bucket, label: "", calls: 2, tokens: 45, total_tokens: 45, success: 2, failure: 0, cost: 0 }] : [];
  return {
    generated_at_ms: Date.now(),
    granularity: body.include?.granularity,
    summary: { total_calls: 2, success_calls: 2, failure_calls: 0, success_rate: 100, total_tokens: 45, total_cost: 0 },
    timeline,
    model_stats: [{ model: "gpt-5.2-codex", calls: 2, total_tokens: 45, cost: 0 }],
  };
};

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data ? JSON.parse(data) : {}));
  });

const codex = (primary, secondary, primaryReset, secondaryReset, plan) => ({
  plan_type: plan,
  rate_limit: {
    allowed: primary < 100,
    limit_reached: primary >= 100,
    primary_window: { used_percent: primary, limit_window_seconds: 18000, reset_after_seconds: primaryReset },
    secondary_window: { used_percent: secondary, limit_window_seconds: 604800, reset_after_seconds: secondaryReset },
  },
});

const upstreamFor = (authIndex, url) => {
  if (url.includes("wham/usage")) {
    if (SPARSE && authIndex === "a1b2c3d4e5f60718") return codex(0, 0, 3 * 3600 + 54 * 60, 6 * 86400 + 22 * 3600, "team");
    if (authIndex === "a1b2c3d4e5f60718") return codex(22, 47, 2 * 3600 + 180, 3.5 * 86400, "plus");
    if (authIndex === "b2c3d4e5f6071829") return codex(8, 19, 4 * 3600, 6 * 86400, "pro");
    if (authIndex === "d4e5f60718293041") return codex(100, 88, 42 * 60, 2.2 * 86400, "plus");
  }
  if (url.includes("oauth/usage")) {
    const base = fixture("claude-usage.json");
    if (authIndex === "e5f6071829304152")
      return { ...base, five_hour: { utilization: 31, resets_at: iso(2.6 * H) }, seven_day: { utilization: 54, resets_at: iso(3.7 * 24 * H) }, seven_day_opus: { utilization: 12, resets_at: iso(3.7 * 24 * H) } };
    return { five_hour: { utilization: 76, resets_at: iso(1.2 * H) }, seven_day: { utilization: 63, resets_at: iso(5 * 24 * H) } };
  }
  if (url.includes("retrieveUserQuota")) {
    const q = fixture("gemini-quota.json");
    q.buckets = q.buckets.map((b) => ({ ...b, resetTime: iso(9.5 * H) }));
    return q;
  }
  if (url.includes("fetchAvailableModels")) {
    const m = fixture("antigravity-models.json");
    for (const v of Object.values(m.models)) if (v.quotaInfo) v.quotaInfo.resetTime = iso(1.8 * H);
    return m;
  }
  return null;
};

createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${CPA_KEY}`) return json(res, 401, { error: "invalid management key" });
  if (req.method === "GET" && req.url.startsWith("/v0/management/auth-files")) return json(res, 200, SPARSE ? SPARSE_AUTH : fixture("auth-files.json"));
  if (req.method === "POST" && req.url === "/v0/management/api-call") {
    const body = await readBody(req);
    const upstream = upstreamFor(body.auth_index, body.url ?? "");
    if (!upstream) return json(res, 200, { status_code: 401, header: {}, body: '{"error":"token for carol@example.org revoked"}' });
    return json(res, 200, { status_code: 200, header: { "Content-Type": ["application/json"] }, body: JSON.stringify(upstream) });
  }
  json(res, 404, { error: "not found" });
}).listen(8317, () => console.log("mock CPA on :8317"));

const MODELS = [
  ["gpt-5.2-codex", 0.5, 0.0012],
  ["claude-opus-4-6", 0.22, 0.0019],
  ["claude-sonnet-4-6", 0.12, 0.0008],
  ["gemini-3-pro", 0.09, 0.0006],
  ["gpt-5.2", 0.05, 0.0009],
  ["gemini-3-flash", 0.02, 0.0001],
];

const series = (from, to, granularity) => {
  const step = granularity === "hour" ? H : 24 * H;
  const start = Math.floor(from / step) * step;
  const out = [];
  for (let t = start; t <= to; t += step) {
    const hour = new Date(t).getHours();
    const daily = granularity === "hour" ? 0.35 + 0.65 * Math.max(0, Math.sin(((hour - 7) / 24) * Math.PI * 2)) : 0.7 + 0.3 * Math.sin(t / (3 * 24 * H));
    const noise = 0.8 + 0.4 * Math.abs(Math.sin(t / 7_777_777));
    const calls = Math.round((granularity === "hour" ? 70 : 1500) * daily * noise);
    const tokens = calls * Math.round(16000 + 6000 * noise);
    out.push({ bucket_ms: t, label: "", calls, tokens, total_tokens: tokens, success: calls - 1, failure: 1, cost: Math.round(tokens * 0.0000013 * 100) / 100 });
  }
  return out;
};

createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${CPAMP_KEY}`) return json(res, 401, { error: "invalid admin key" });
  if (req.method === "POST" && req.url === "/v0/management/monitoring/analytics") {
    const body = await readBody(req);
    if (SPARSE) return json(res, 200, sparseAnalytics(body));
    const timeline = series(body.from_ms, body.to_ms, body.include?.granularity ?? "hour");
    const calls = timeline.reduce((s, p) => s + p.calls, 0);
    const tokens = timeline.reduce((s, p) => s + p.total_tokens, 0);
    const cost = timeline.reduce((s, p) => s + p.cost, 0);
    return json(res, 200, {
      generated_at_ms: Date.now(),
      granularity: body.include?.granularity,
      summary: { total_calls: calls, success_calls: calls - timeline.length, failure_calls: timeline.length, success_rate: 98.7, total_tokens: tokens, total_cost: cost },
      timeline,
      model_stats: MODELS.map(([model, share]) => ({ model, calls: Math.round(calls * share), total_tokens: Math.round(tokens * share), cost: Math.round(cost * share * 100) / 100 })),
      channel_share: [{ auth_index: "a1b2c3d4e5f60718", account_snapshot: "alice.wonder@example.com", calls }],
    });
  }
  if (req.url.startsWith("/v0/management/")) return json(res, 404, { error: "not proxied in mock" });
  json(res, 404, { error: "not found" });
}).listen(18317, () => console.log("mock CPAMP on :18317"));
