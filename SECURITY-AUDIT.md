# Security audit — origin anonymity (v0.1.0)

Goal: a visitor of the public page cannot learn where the origin CPA / CPAMP panels are, cannot reach
them through this app, and cannot identify the accounts behind the pool.

Automated coverage: `tests/security.test.ts` (vitest, runs in CI) and `scripts/leak-check.mjs`
(runs in CI against a real production build). Result at release: **all checks pass**.

| # | Requirement | How it holds | Covered by |
|---|---|---|---|
| 1 | No upstream URL / host / IP / port / path / version / management route in `/api/public`, HTML, client JS, error bodies, headers | Public JSON is rebuilt field by field from a typed whitelist (`lib/publicize.ts`); nothing is spread from upstream. Final `scrubSnapshot` pass blanks any string containing a configured base URL, host, `host:port`, `:port`, path or key. Source flags are neutral (`quota` / `usage`). | `security.test.ts` canary e2e (ok / hostile / down / redirect upstreams); `leak-check.mjs` greps `.next/static` + prerendered output for canary values set at build time and probes `/`, `/api/public`, `/api/health`, 404s at runtime with both an unreachable canary origin and live mocks |
| 2 | Server-side env only | Config read only in `lib/config.ts` (`import "server-only"`); `upstream.ts` / `service.ts` are server-only too; the client component imports only types. No `NEXT_PUBLIC_*` anywhere. Secrets are runtime env, never Docker build args. | static source-tree tests; leak-check bundle grep (`next_public_`) |
| 3 | `productionBrowserSourceMaps: false`, `poweredByHeader: false` | Set in `next.config.ts`. | config test; leak-check fails on any `.map` in `.next/static` and on `x-powered-by` |
| 4 | No Server / Via / X-Upstream / Location forwarded; no upstream body, header, status text or redirect passthrough | Responses are created locally with `Response.json`; upstream headers are never read except `Retry-After` (for backoff, not forwarded). Upstream errors become internal `UpstreamError(status)` and the public output is `sources: error` (200) or a generic `{"error":"unavailable"}` 503. | canary e2e (upstream sends `Server`, `Via`, `X-Upstream`, statusText and error bodies with the canary host); generic-503 test |
| 5 | No SSRF / open proxy | Only three fixed upstream endpoints (`auth-files`, `api-call`, `monitoring/analytics`) on env-configured base URLs; `api-call` targets are four hard-coded provider URLs. Nothing from the incoming request (path, query, headers, provider, auth id) is used. No rewrites, redirects, middleware/proxy, catch-all routes; remote image optimisation disabled (`images.unoptimized`, empty `remotePatterns`). Only routes: `/`, `/api/public`, `/api/health`. | "fixed endpoints" test (request with `?url=&path=&auth_index=&provider=` + `X-Forwarded-Host`); route inventory test; leak-check 404 probes and `/_next/image?url=…` probe |
| 6 | Upstream fetch hardening | `redirect: "error"` (Location never followed), `AbortSignal.timeout` (20 s / 30 s), `credentials: "omit"`, `cache: "no-store"`, 8 MB body cap, JSON parse errors mapped to a generic error. | fixed-endpoints test asserts `redirect` and `signal`; redirect-mode e2e |
| 7 | Masked identities not reversible | Account keys are per-snapshot ordinals (`a1…`), aliases are ordinals per provider (`Codex #1`); no hash of email / file name / auth_index exists at all. `MASK_MODE=partial` (opt-in) shows only the first two alphanumerics of the mailbox. Provider types with dots/hosts/emails collapse to `other`; model names that look like a URL, host, IP, `:port` or path become `other`. Per-account sampling timestamps were removed from the public output. | ordinal-key test (changing emails/files/auth_index leaves keys identical); location-detector tests; existing desensitizer tests (no emails, `.json`, `auth_index`, tokens) |
| 8 | Page cannot hammer the origin | Single-flight in-process snapshot cache (`CACHE_TTL_SECONDS`, min 10 s); errors are cached too. Per-account quota sampling every 5–10 min with backoff (≥60 s, honours `Retry-After`, ≤1 h). `api-call` fan-out limited to 6 concurrent. Per-client rate limit on `/api/public` (`RATE_LIMIT_PER_MINUTE`). | cache test (40 concurrent requests → 1 credential-list fetch); rate-limit test |
| 9 | Deployment guidance | README "安全建议": own domain + CDN, never publish CPA/CPAMP ports, sidecar on internal docker network only, bind this container to `127.0.0.1`, `TRUST_PROXY=false` if exposed directly. Compose example runs read-only, `cap_drop: ALL`, `no-new-privileges`, non-root user (uid 1001). | — |

## Residual notes

- Intended public data: provider types, account counts per pool, aliases, plan names, window percentages
  and reset times, aggregate usage and model names. Anyone can see how many accounts you have per provider; hide
  a provider entirely with `HIDE_PROVIDERS`.
- With `TRUST_PROXY=true` and the container exposed directly (no proxy), `X-Forwarded-For` can be spoofed to
  bypass the per-client rate limit. The origin is still protected by the snapshot cache.
- Server logs contain only generic messages ("credential list unavailable"), never shown to clients.
- `generatedAt` reveals when the cache last refreshed; this is intended.
- `timeZone` is the display zone from `TIME_ZONE` (validated against Intl as an IANA name, otherwise `UTC`), used to bucket and label the usage chart; the bucket timestamps already imply it. It also passes through `scrubSnapshot`.
