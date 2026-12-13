// Origin leak check against a real production build (runs in CI after `next build`).
//
// 1. Greps the client bundles (.next/static) and prerendered output for canary upstream values that
//    were present in the environment at build time.
// 2. Starts `next start` twice — once pointing at an unreachable canary host (error paths), once at the
//    local mock upstreams (happy path) — and checks every response body and header for upstream
//    identifiers, plus that unknown routes 404 and nothing behaves like a proxy.
//
// Usage: CANARY build first (see .github/workflows/docker.yml), then `node scripts/leak-check.mjs`.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const CANARY = {
  CPA_BASE_URL: "http://canary-host-9f3a:8317",
  CPA_MANAGEMENT_KEY: "canary-mgmt-key-5b2d",
  CPAMP_BASE_URL: "http://canary-cpamp-7c1e:18317",
  CPAMP_ADMIN_KEY: "canary-admin-key-e81f",
};
const CANARY_TOKENS = ["canary-host-9f3a", "canary-cpamp-7c1e", "canary-mgmt-key-5b2d", "canary-admin-key-e81f", ":8317", ":18317"];
const ROUTE_TOKENS = ["/v0/management", "auth-files", "api-call", "monitoring/analytics", "management-key", "x-management"];

let failures = 0;
const fail = (msg) => {
  failures += 1;
  console.error(`✗ ${msg}`);
};
const ok = (msg) => console.log(`✓ ${msg}`);

// ---------- 1. static bundles ----------
const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((name) => {
        const p = join(dir, name);
        return statSync(p).isDirectory() ? walk(p) : [p];
      })
    : [];

const staticFiles = walk(".next/static");
if (staticFiles.length === 0) fail(".next/static is empty — run `next build` first");
const mapFiles = staticFiles.filter((f) => f.endsWith(".map"));
if (mapFiles.length > 0) fail(`browser source maps present: ${mapFiles.slice(0, 3).join(", ")}`);
const builtText = [...staticFiles, ...walk(".next/server/app").filter((f) => /\.(html|rsc|body|meta|json)$/.test(f))];
let scanned = 0;
for (const file of builtText) {
  const text = readFileSync(file, "utf8").toLowerCase();
  scanned += 1;
  for (const token of [...CANARY_TOKENS.slice(0, 4), "next_public_"]) if (text.includes(token)) fail(`${file} contains ${token}`);
}
ok(`scanned ${scanned} built files for canary values`);

// ---------- 2. runtime ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = (cmd, args, env) => spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
const waitFor = async (url, tries = 60) => {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`server at ${url} did not start`);
};

const PROBES = [
  ["/", 200],
  ["/api/public", 200],
  ["/api/public?url=http://evil.example&path=/v0/management/config&auth_index=x", 200],
  ["/api/health", 200],
  ["/v0/management/auth-files", 404],
  ["/api/v0/management/config", 404],
  ["/api/public/../../v0/management/usage", 404],
  ["/management.html", 404],
  ["/api/proxy?url=http://canary-host-9f3a:8317/", 404],
  ["/does-not-exist", 404],
];

const checkServer = async (label, port, env, forbidden) => {
  const server = start("node_modules/.bin/next", ["start", "-p", String(port)], { ...env, RATE_LIMIT_PER_MINUTE: "1000" });
  let logs = "";
  server.stdout.on("data", (d) => (logs += d));
  server.stderr.on("data", (d) => (logs += d));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${base}/api/health`);
    for (const [path, expected] of PROBES) {
      const res = await fetch(base + path, {
        redirect: "manual",
        headers: { "X-Forwarded-Host": "evil.example", "X-Forwarded-For": "5.6.7.8", Host: `127.0.0.1:${port}` },
      });
      const body = (await res.text()).toLowerCase();
      const headers = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n").toLowerCase();
      if (res.status !== expected) fail(`[${label}] ${path} → ${res.status}, expected ${expected}`);
      if (res.status >= 300 && res.status < 400) fail(`[${label}] ${path} redirected to ${res.headers.get("location")}`);
      for (const h of ["server", "via", "x-powered-by", "x-upstream"]) if (res.headers.get(h)) fail(`[${label}] ${path} sent ${h} header`);
      for (const token of [...forbidden, ...ROUTE_TOKENS]) {
        if (body.includes(token.toLowerCase())) fail(`[${label}] ${path} body contains ${token}`);
        if (headers.includes(token.toLowerCase())) fail(`[${label}] ${path} headers contain ${token}`);
      }
    }
    // remote image optimisation must not fetch arbitrary URLs
    const img = await fetch(`${base}/_next/image?url=${encodeURIComponent("http://canary-host-9f3a:8317/x.png")}&w=64&q=75`);
    if (img.status < 400) fail(`[${label}] /_next/image fetched a remote URL (${img.status})`);
    const json = await (await fetch(`${base}/api/public`)).json();
    ok(`[${label}] probes done (sources ${JSON.stringify(json.sources)}, ${json.accounts.length} accounts)`);
    return json;
  } finally {
    server.kill("SIGTERM");
    await sleep(500);
    if (process.env.LEAK_CHECK_VERBOSE) console.log(logs);
  }
};

// a) unreachable canary origin: exercises every error path
const down = await checkServer("canary-down", 3101, CANARY, CANARY_TOKENS);
if (down.sources.quota !== "error" || down.sources.usage !== "error") fail("canary run should report both sources as error");

// b) mock upstreams on loopback: happy path
const mock = start("node", ["scripts/mock-upstreams.mjs"], {});
await sleep(800);
try {
  const live = await checkServer(
    "mock-live",
    3102,
    {
      CPA_BASE_URL: "http://127.0.0.1:8317",
      CPA_MANAGEMENT_KEY: "mock-mgmt-key",
      CPAMP_BASE_URL: "http://127.0.0.1:18317",
      CPAMP_ADMIN_KEY: "mock-admin-key",
    },
    ["127.0.0.1", ":8317", ":18317", "mock-mgmt-key", "mock-admin-key", "@example.", ".json"],
  );
  if (live.sources.quota !== "ok" || live.sources.usage !== "ok") fail(`mock run sources not ok: ${JSON.stringify(live.sources)}`);
  if (live.accounts.length === 0) fail("mock run returned no accounts");
} finally {
  mock.kill("SIGTERM");
}

if (failures > 0) {
  console.error(`\n${failures} leak-check failure(s)`);
  process.exit(1);
}
console.log("\nleak check passed");
