"use client";

import { useEffect, useMemo, useState } from "react";
import { bucketLabel, type Granularity } from "@/lib/buckets";
import type { AccountStatus, ProviderPool, PublicAccount, PublicSnapshot, QuotaWindow, UsageRange } from "@/lib/types";
import { dict, type Dict, type Lang } from "./i18n";

type RangeKey = "24h" | "7d" | "30d";
type Metric = "requests" | "tokens" | "cost";
type ThemePref = "light" | "dark" | "system";

const PROVIDER_NAME: Record<string, string> = { codex: "Codex", claude: "Claude", "gemini-cli": "Gemini", antigravity: "Antigravity" };
const providerName = (type: string) =>
  PROVIDER_NAME[type] ?? (type === "other" ? "Other" : type.replace(/(^|[-_])(\w)/g, (_, s: string, c: string) => (s ? " " : "") + c.toUpperCase()));

const compact = (value: number, lang: Lang) => {
  if (lang === "zh") {
    if (value >= 1e8) return `${(value / 1e8).toFixed(value >= 1e9 ? 0 : 1)}亿`;
    if (value >= 1e4) return `${(value / 1e4).toFixed(value >= 1e6 ? 0 : 1)}万`;
    return value.toLocaleString("zh-CN");
  }
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
};
const money = (value: number) => `$${value >= 100 ? value.toFixed(0) : value.toFixed(2)}`;

/** Accent while healthy; amber/red are reserved for low or empty quota. */
const tone = (remaining: number) => (remaining <= 0 ? "var(--bad)" : remaining < 20 ? "var(--warn)" : "var(--accent-bar)");

const countdown = (iso: string | null, now: number, t: Dict) => {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const mins = Math.floor(ms / 60_000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `${d}${t.d} ${h}${t.h}`;
  if (h > 0) return `${h}${t.h} ${m}${t.m}`;
  return `${Math.max(1, m)}${t.m}`;
};

const windowLabel = (w: QuotaWindow, t: Dict) => t.windows[w.label] ?? w.label;

const applyTheme = (pref: ThemePref) => {
  const dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
};

export function Dashboard({ initial }: { initial: PublicSnapshot | null }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [lang, setLang] = useState<Lang>("zh");
  const [theme, setTheme] = useState<ThemePref>("system");
  const [now, setNow] = useState(() => (initial ? Date.parse(initial.generatedAt) : 0));
  const t = dict[lang];

  useEffect(() => {
    const saved = window.localStorage.getItem("lang");
    if (saved === "en" || saved === "zh") setLang(saved);
    const savedTheme = window.localStorage.getItem("theme");
    if (savedTheme === "light" || savedTheme === "dark") setTheme(savedTheme);
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  }, [lang]);

  useEffect(() => {
    const every = Math.max(30, snapshot?.cacheSeconds ?? 60) * 1000;
    const poll = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/public", { cache: "no-store" });
        if (res.ok) setSnapshot(await res.json());
      } catch {
        /* keep last snapshot */
      }
    }, every);
    return () => window.clearInterval(poll);
  }, [snapshot?.cacheSeconds]);

  const toggleLang = () => {
    const next = lang === "zh" ? "en" : "zh";
    setLang(next);
    window.localStorage.setItem("lang", next);
  };
  const chooseTheme = (next: ThemePref) => {
    setTheme(next);
    if (next === "system") window.localStorage.removeItem("theme");
    else window.localStorage.setItem("theme", next);
  };

  const ago = useMemo(() => {
    if (!snapshot || !now) return "";
    const s = Math.max(0, Math.round((now - Date.parse(snapshot.generatedAt)) / 1000));
    return s < 10 ? t.justNow : s < 60 ? t.secondsAgo(s) : t.minutesAgo(Math.round(s / 60));
  }, [snapshot, now, t]);

  const degraded = snapshot && (snapshot.sources.quota === "error" || snapshot.sources.usage === "error");
  const pools = snapshot?.pools ?? [];
  const supportedPools = pools.filter((pool) => pool.supported);
  const accounts = snapshot?.accounts ?? [];
  const timeZone = snapshot?.timeZone ?? "UTC";
  const [range, setRange] = useState<RangeKey>("24h");
  const [metric, setMetric] = useState<Metric>("tokens");

  // Spacing scale: 16px between cards/sections, 24px card padding and header gap.
  // Desktop: header + pool row + a main row that fills the rest of the viewport; both columns stretch
  // to the same height and scroll inside.
  return (
    <main className="mx-auto flex w-full max-w-[1320px] min-[1800px]:max-w-[1480px] flex-col gap-4 px-4 py-6 sm:px-6 lg:h-dvh lg:min-h-[640px] lg:overflow-hidden lg:px-8 lg:py-6">
      <header className="mb-2 flex shrink-0 items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-[22px] font-semibold leading-7 tracking-[-0.02em] sm:text-[24px] sm:leading-8">{snapshot?.title ?? "服务状态"}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] leading-5" style={{ color: "var(--ink-3)" }}>
            <span className="inline-flex items-center gap-1.5" style={{ color: degraded ? "var(--warn)" : "var(--ink-2)" }}>
              <span className="relative inline-flex h-2 w-2">
                <span className="absolute inset-0 rounded-full opacity-25" style={{ background: degraded ? "var(--warn)" : "var(--ok)", transform: "scale(1.75)" }} />
                <span className="relative h-2 w-2 rounded-full" style={{ background: degraded ? "var(--warn)" : "var(--ok)" }} />
              </span>
              {degraded ? t.degradedShort : t.allGood}
            </span>
            <span aria-hidden>·</span>
            <span suppressHydrationWarning>
              {t.updated} {ago}
            </span>
            <span className="hidden sm:inline" aria-hidden>
              ·
            </span>
            <span className="hidden sm:inline">{t.footer(snapshot?.cacheSeconds ?? 60)}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="seg icons" role="group" aria-label="theme">
            {(["light", "dark", "system"] as ThemePref[]).map((key) => (
              <button key={key} aria-pressed={theme === key} onClick={() => chooseTheme(key)} title={t.theme[key]} aria-label={t.theme[key]}>
                <ThemeIcon kind={key} />
              </button>
            ))}
          </div>
          <div className="seg">
            <button onClick={toggleLang} aria-label="language" aria-pressed="false">
              {lang === "zh" ? "EN" : "中"}
            </button>
          </div>
        </div>
      </header>

      {degraded ? (
        <p className="shrink-0 text-[13px] leading-5" style={{ color: "var(--warn)" }}>
          {t.sourceDown}
        </p>
      ) : null}

      {supportedPools.length > 0 ? <Pools pools={supportedPools} t={t} now={now} /> : null}

      <div className="grid grid-cols-1 gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)]">
        <UsageSection
          usage={snapshot?.usage ?? null}
          showCost={snapshot?.showCost ?? false}
          t={t}
          lang={lang}
          timeZone={timeZone}
          range={range}
          setRange={setRange}
          metric={metric}
          setMetric={setMetric}
        />
        <AccountsCard accounts={accounts} pools={pools} t={t} now={now} />
      </div>

      <footer className="pt-4 text-center text-[12.5px] sm:hidden" style={{ color: "var(--ink-3)" }}>
        {t.footer(snapshot?.cacheSeconds ?? 60)}
      </footer>
    </main>
  );
}

/** Shared card header: identical height, padding and divider in every card so titles line up across columns. */
function CardHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-6" style={{ borderColor: "var(--line)" }}>
      <h2 className="truncate text-[15px] font-semibold leading-5 tracking-[-0.01em]">{title}</h2>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

function ThemeIcon({ kind }: { kind: ThemePref }) {
  const common = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (kind === "light")
    return (
      <svg {...common} aria-hidden>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
      </svg>
    );
  if (kind === "dark")
    return (
      <svg {...common} aria-hidden>
        <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
      </svg>
    );
  return (
    <svg {...common} aria-hidden>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M8.5 20h7M12 16.5V20" />
    </svg>
  );
}

// ---------------- pools ----------------

// Equal columns with the same 16px gap as the main row, so 2- and 4-pool rows share its centre gutter.
const POOL_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-3",
  4: "grid-cols-2 lg:grid-cols-4",
};

function Pools({ pools, t, now }: { pools: ProviderPool[]; t: Dict; now: number }) {
  const cols = POOL_COLS[pools.length] ?? "grid-cols-2 lg:grid-cols-4";
  return (
    <section className={`grid shrink-0 gap-4 ${cols}`}>
      {pools.map((pool) =>
        pools.length === 1 ? (
          <PoolStrip key={`${pool.provider}:${pool.providerType}`} pool={pool} t={t} now={now} />
        ) : (
          <PoolCard key={`${pool.provider}:${pool.providerType}`} pool={pool} t={t} now={now} />
        ),
      )}
    </section>
  );
}

function PoolStrip({ pool, t, now }: { pool: ProviderPool; t: Dict; now: number }) {
  const reset = countdown(pool.nextResetAt, now, t);
  const pct = pool.remainingPercent;
  return (
    <div className="panel flex flex-col gap-3 px-6 py-4 sm:h-[76px] sm:flex-row sm:items-center sm:gap-6 sm:py-0">
      <div className="flex items-baseline justify-between gap-3 sm:w-[160px] sm:shrink-0 sm:flex-col sm:items-start sm:gap-0.5">
        <span className="text-[15px] font-semibold leading-5 tracking-[-0.01em]">{providerName(pool.providerType)}</span>
        <span className="text-[12.5px] leading-5" style={{ color: "var(--ink-3)" }}>
          {t.available} <span className="num" style={{ color: "var(--ink-2)" }}>{pool.available}</span>/{pool.total} {t.accountsUnit}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-6">
        <div className="flex w-[104px] shrink-0 items-baseline gap-1">
          <span className="num text-[28px] font-semibold leading-none tracking-[-0.03em]">{pct === null ? "–" : Math.round(pct)}</span>
          <span className="text-[13px]" style={{ color: "var(--ink-3)" }}>
            % {t.remaining}
          </span>
        </div>
        <div className="track h-2 min-w-0 flex-1">
          <div className="h-full rounded-full transition-all" style={{ width: `${pct ?? 0}%`, background: tone(pct ?? 0) }} />
        </div>
        {reset ? (
          <span className="hidden shrink-0 text-right text-[12.5px] sm:block" style={{ color: "var(--ink-3)" }}>
            {t.nextReset} · <span className="num">{reset}</span>
          </span>
        ) : null}
      </div>
      {reset ? (
        <p className="-mt-1 text-[12px] leading-4 sm:hidden" style={{ color: "var(--ink-3)" }}>
          {t.nextReset} · {reset}
        </p>
      ) : null}
    </div>
  );
}

function PoolCard({ pool, t, now }: { pool: ProviderPool; t: Dict; now: number }) {
  const reset = countdown(pool.nextResetAt, now, t);
  const pct = pool.remainingPercent;
  return (
    <div className="panel flex flex-col px-6 py-4">
      <div className="flex h-5 items-center justify-between gap-2">
        <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">{providerName(pool.providerType)}</span>
        <span className="shrink-0 text-[12.5px]" style={{ color: "var(--ink-3)" }}>
          <span className="num" style={{ color: "var(--ink-2)" }}>{pool.available}</span>/{pool.total}
        </span>
      </div>
      <div className="mt-3 flex h-7 items-end gap-1">
        <span className="num text-[28px] font-semibold leading-none tracking-[-0.03em]">{pct === null ? "–" : Math.round(pct)}</span>
        <span className="text-[13px] leading-none" style={{ color: "var(--ink-3)" }}>
          % {t.remaining}
        </span>
      </div>
      <div className="track mt-3 h-1.5">
        <div className="h-full rounded-full transition-all" style={{ width: `${pct ?? 0}%`, background: tone(pct ?? 0) }} />
      </div>
      <p className="mt-2 h-4 truncate text-[12px] leading-4" style={{ color: "var(--ink-3)" }}>
        {reset ? `${t.nextReset} · ${reset}` : "\u00a0"}
      </p>
    </div>
  );
}

// ---------------- accounts ----------------

const STATUS_ORDER: AccountStatus[] = ["ok", "exhausted", "logged-out", "stale", "disabled", "unsupported", "unknown"];

function AccountsCard({ accounts, pools, t, now }: { accounts: PublicAccount[]; pools: ProviderPool[]; t: Dict; now: number }) {
  const groups = groupAccounts(accounts);
  const counts = STATUS_ORDER.map((s) => [s, accounts.filter((a) => a.status === s).length] as const).filter(([, n]) => n > 0);
  return (
    <section className="panel flex min-h-0 flex-col overflow-hidden">
      <CardHeader title={t.accountList}>
        <span className="num rounded-md px-2 text-[12px] leading-6" style={{ color: "var(--ink-2)", background: "var(--track)" }}>
          {accounts.length}
        </span>
      </CardHeader>
      {accounts.length > 0 ? (
        <div className="scroll-area max-h-[70vh] min-h-0 lg:max-h-none lg:flex-1">
          {groups.map(([type, list], gi) => {
            const pool = pools.find((p) => p.providerType === type);
            return (
              <div key={type}>
                <div
                  className="sticky top-0 z-10 flex h-9 items-center justify-between px-6 text-[12.5px]"
                  style={{ background: "var(--panel-solid)", color: "var(--ink-3)", borderTop: gi === 0 ? "none" : "1px solid var(--line)", borderBottom: "1px solid var(--line)" }}
                >
                  <span className="font-medium" style={{ color: "var(--ink-2)" }}>
                    {providerName(type)}
                  </span>
                  {pool ? (
                    <span>
                      {pool.supported ? null : <span className="mr-2">{t.noQuota} ·</span>}
                      {t.available} <span className="num" style={{ color: "var(--ink-2)" }}>{pool.available}</span>/{pool.total}
                    </span>
                  ) : null}
                </div>
                {list.map((account, i) => (
                  <AccountRow key={account.key} account={account} t={t} now={now} first={i === 0} />
                ))}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex min-h-[160px] flex-1 items-center justify-center text-[14px]" style={{ color: "var(--ink-3)" }}>
          {t.noAccounts}
        </div>
      )}
      {counts.length > 0 ? (
        <div className="mt-auto flex min-h-11 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t px-6 py-3 text-[12.5px] leading-5" style={{ borderColor: "var(--line)", color: "var(--ink-3)" }}>
          {counts.map(([s, n]) => (
            <span key={s} className="inline-flex shrink-0 items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[s] }} />
              {t.status[s]}
              <span className="num font-medium" style={{ color: "var(--ink-2)" }}>
                {n}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

const groupAccounts = (accounts: PublicAccount[]) => {
  const groups = new Map<string, PublicAccount[]>();
  for (const account of accounts) groups.set(account.providerType, [...(groups.get(account.providerType) ?? []), account]);
  return [...groups.entries()];
};

const STATUS_COLOR: Record<AccountStatus, string> = {
  ok: "var(--ok)",
  exhausted: "var(--bad)",
  "logged-out": "var(--bad)",
  stale: "var(--warn)",
  disabled: "var(--ink-3)",
  unsupported: "var(--ink-3)",
  unknown: "var(--ink-3)",
};

function AccountRow({ account, t, now, first }: { account: PublicAccount; t: Dict; now: number; first: boolean }) {
  const dim = account.status === "logged-out" || account.status === "disabled";
  return (
    <div className="px-6 py-4" style={{ borderTop: first ? "none" : "1px solid var(--line)", opacity: dim ? 0.6 : 1 }}>
      <div className="flex h-6 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[14px] font-medium">{account.alias}</span>
          {account.plan ? (
            <span className="shrink-0 rounded-md px-1.5 text-[11.5px] leading-5" style={{ background: "var(--track)", color: "var(--ink-2)" }}>
              {account.plan}
            </span>
          ) : null}
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-[12.5px]" style={{ color: "var(--ink-2)" }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[account.status] }} />
          {t.status[account.status]}
        </span>
      </div>
      {account.windows.length > 0 ? (
        <div className={`mt-3 grid grid-cols-1 gap-x-6 gap-y-3 ${account.windows.length >= 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
          {account.windows.map((w) => {
            const reset = countdown(w.resetsAt, now, t);
            return (
              <div key={w.id} className="min-w-0">
                <div className="mb-1.5 flex h-5 items-center justify-between gap-2 text-[12.5px]">
                  <span className="truncate" style={{ color: "var(--ink-2)" }}>
                    {windowLabel(w, t)}
                  </span>
                  <span className="num w-12 shrink-0 text-right font-medium" style={{ color: "var(--ink)" }}>
                    {Math.round(w.remainingPercent)}%
                  </span>
                </div>
                <div className="track h-1.5">
                  <div className="h-full rounded-full" style={{ width: `${w.remainingPercent}%`, background: tone(w.remainingPercent) }} />
                </div>
                <div className="mt-1.5 h-4 truncate text-[12px] leading-4" style={{ color: "var(--ink-3)" }}>
                  {reset ? `${reset}${t.resetsIn}` : w.resetsAt === null && w.usedPercent === 0 ? t.notStarted : "\u00a0"}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// ---------------- usage ----------------

const GRANULARITY: Record<RangeKey, Granularity> = { "24h": "hour", "7d": "day", "30d": "day" };

function UsageSection({
  usage,
  showCost,
  t,
  lang,
  timeZone,
  range,
  setRange,
  metric,
  setMetric,
}: {
  usage: PublicSnapshot["usage"] | null;
  showCost: boolean;
  t: Dict;
  lang: Lang;
  timeZone: string;
  range: RangeKey;
  setRange: (r: RangeKey) => void;
  metric: Metric;
  setMetric: (m: Metric) => void;
}) {
  const metrics: Metric[] = showCost ? ["requests", "tokens", "cost"] : ["requests", "tokens"];
  const fmt = (m: Metric, v: number) => (m === "cost" ? money(v) : compact(v, lang));
  const data = usage ? usage[range] : null;

  return (
    <section className="panel flex min-h-0 flex-col overflow-hidden">
      <CardHeader title={t.usage}>
        {usage ? (
          <div className="seg" role="group">
            {(["24h", "7d", "30d"] as RangeKey[]).map((key) => (
              <button key={key} aria-pressed={range === key} onClick={() => setRange(key)}>
                {key}
              </button>
            ))}
          </div>
        ) : null}
      </CardHeader>
      {data ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 p-6">
          <div className={`grid shrink-0 gap-3 sm:gap-4 ${showCost ? "grid-cols-3" : "grid-cols-2"}`}>
            {metrics.map((m) => {
              const value = m === "cost" ? (data.cost ?? 0) : data[m];
              return (
                <button key={m} onClick={() => setMetric(m)} aria-pressed={metric === m} className="tile h-[64px] min-w-0 px-3 text-left sm:h-[72px] sm:px-4 lg:[@media(max-height:760px)]:h-[64px]">
                  <div className="truncate text-[12.5px] leading-5" style={{ color: metric === m ? "var(--accent)" : "var(--ink-3)" }}>
                    {t[m]}
                  </div>
                  <div className="num mt-0.5 truncate text-[18px] font-semibold leading-7 tracking-[-0.02em] sm:mt-1 sm:text-[22px]">{fmt(m, value)}</div>
                </button>
              );
            })}
          </div>
          <Chart data={data} metric={metric} range={range} lang={lang} t={t} timeZone={timeZone} fmt={(v) => fmt(metric, v)} />
          {data.models.length > 0 ? (
            <div className="flex shrink flex-col border-t pt-4 lg:max-h-[40%] lg:min-h-[100px]" style={{ borderColor: "var(--line)" }}>
              <div className="mb-3 flex h-5 shrink-0 items-center justify-between text-[12.5px]" style={{ color: "var(--ink-3)" }}>
                <span>{t.byModel}</span>
                <span>{t[metric]}</span>
              </div>
              <Models data={data} metric={metric} fmt={(v) => fmt(metric, v)} t={t} />
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-[200px] flex-1 items-center justify-center text-[14px]" style={{ color: "var(--ink-3)" }}>
          {t.noUsage}
        </div>
      )}
    </section>
  );
}

function Chart({
  data,
  metric,
  range,
  lang,
  t,
  timeZone,
  fmt,
}: {
  data: UsageRange;
  metric: Metric;
  range: RangeKey;
  lang: Lang;
  t: Dict;
  timeZone: string;
  fmt: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const g = GRANULARITY[range];
  const points = data.points;
  const values = points.map((p) => (metric === "cost" ? (p.cost ?? 0) : p[metric]));
  const max = Math.max(...values, 0);
  const n = values.length;
  const peakIndex = max > 0 ? values.indexOf(max) : -1;

  // Label every k-th bucket counted back from the newest, so "now" is always labelled.
  const every = range === "24h" ? 6 : range === "7d" ? 1 : 5;
  const barMax = range === "7d" ? 30 : range === "24h" ? 14 : 12;
  const caption = range === "24h" ? t.hourly : t.daily(range === "7d" ? 7 : 30);

  return (
    <div className="flex min-h-0 flex-col lg:min-h-[140px] lg:flex-1">
      <div className="mb-2 flex h-5 shrink-0 items-baseline justify-between gap-3 text-[12.5px]" style={{ color: "var(--ink-3)" }}>
        {hover !== null && points[hover] ? (
          <>
            <span className="truncate">{bucketLabel(points[hover]!.t, g, timeZone, lang, true)}</span>
            <span className="num shrink-0 font-medium" style={{ color: "var(--ink)" }}>
              {fmt(values[hover]!)}
            </span>
          </>
        ) : (
          <>
            <span className="truncate">{caption}</span>
            {peakIndex >= 0 ? (
              <span className="shrink-0">
                {t.peak} <span className="num font-medium" style={{ color: "var(--ink)" }}>{fmt(max)}</span>
                <span className="ml-1">· {bucketLabel(points[peakIndex]!.t, g, timeZone, lang)}</span>
              </span>
            ) : null}
          </>
        )}
      </div>
      <div className="relative h-40 lg:h-auto lg:min-h-[88px] lg:flex-1" onMouseLeave={() => setHover(null)}>
        {/* faint guides */}
        {[0, 50].map((top) => (
          <div key={top} className="pointer-events-none absolute inset-x-0 border-t border-dashed" style={{ top: `${top}%`, borderColor: "var(--line)" }} />
        ))}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 border-t" style={{ borderColor: "var(--line)" }} />
        <div className="absolute inset-0 flex items-end">
          {values.map((v, i) => {
            const pct = max > 0 ? (v / max) * 92 : 0;
            const activeBar = hover === i || (hover === null && i === peakIndex);
            return (
              <div
                key={points[i]!.t}
                className="flex h-full min-w-0 flex-1 items-end justify-center"
                onMouseEnter={() => setHover(i)}
                onTouchStart={() => setHover(i)}
              >
                <div
                  className="bar rounded-t-[3px]"
                  style={{
                    width: `min(${barMax}px, 62%)`,
                    height: v > 0 ? `max(4px, ${pct}%)` : "3px",
                    background: v > 0 ? "var(--accent-bar)" : "var(--stub)",
                    opacity: v > 0 ? (activeBar ? 1 : hover === null ? 0.78 : 0.5) : 1,
                    borderRadius: v > 0 ? "3px 3px 1px 1px" : "2px",
                  }}
                />
              </div>
            );
          })}
        </div>
        {max === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px]" style={{ color: "var(--ink-3)" }}>
            {t.noUsage}
          </div>
        ) : null}
      </div>
      <div className="mt-2 flex h-4 shrink-0 text-[11.5px] leading-4" style={{ color: "var(--ink-3)" }}>
        {points.map((p, i) => (
          <div key={p.t} className={`flex min-w-0 flex-1 ${i === n - 1 ? "justify-end" : i === 0 ? "justify-start" : "justify-center"}`}>
            {(n - 1 - i) % every === 0 ? <span className="num whitespace-nowrap">{bucketLabel(p.t, g, timeZone, lang)}</span> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function Models({ data, metric, t, fmt }: { data: UsageRange; metric: Metric; t: Dict; fmt: (v: number) => string }) {
  const rows = data.models.map((m) => ({ ...m, v: metric === "cost" ? (m.cost ?? 0) : m[metric] }));
  const total = rows.reduce((s, r) => s + r.v, 0) || 1;
  const sorted = [...rows].sort((a, b) => (a.model === "other" ? 1 : b.model === "other" ? -1 : b.v - a.v));
  return (
    <div className="scroll-area min-h-0 flex-1">
      <div className={`grid grid-cols-1 gap-x-6 gap-y-3 ${sorted.length > 2 ? "sm:grid-cols-2" : ""}`}>
        {sorted.map((row) => (
          <div key={row.model} className="min-w-0 text-[13px]">
            <div className="mb-1.5 flex h-5 items-center justify-between gap-3">
              <span className="truncate" style={{ color: "var(--ink-2)" }}>
                {row.model === "other" ? t.other : row.model}
              </span>
              <span className="flex shrink-0 items-center" style={{ color: "var(--ink-3)" }}>
                <span className="num w-16 text-right font-medium" style={{ color: "var(--ink)" }}>
                  {fmt(row.v)}
                </span>
                <span className="num w-10 text-right text-[12px]">{Math.round((row.v / total) * 100)}%</span>
              </span>
            </div>
            <div className="track h-1">
              <div className="h-full rounded-full" style={{ width: `${(row.v / total) * 100}%`, background: "var(--accent-bar)", opacity: 0.75 }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
