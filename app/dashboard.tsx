"use client";

import { useEffect, useMemo, useState } from "react";
import type { AccountStatus, ProviderPool, PublicAccount, PublicSnapshot, QuotaWindow, UsageRange } from "@/lib/types";
import { dict, type Dict, type Lang } from "./i18n";

type RangeKey = "24h" | "7d" | "30d";
type Metric = "requests" | "tokens" | "cost";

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

const tone = (remaining: number) => (remaining <= 0 ? "var(--bad)" : remaining < 20 ? "var(--warn)" : "var(--accent)");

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

export function Dashboard({ initial }: { initial: PublicSnapshot | null }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [lang, setLang] = useState<Lang>("zh");
  const [now, setNow] = useState(() => (initial ? Date.parse(initial.generatedAt) : 0));
  const t = dict[lang];

  useEffect(() => {
    const saved = window.localStorage.getItem("lang");
    if (saved === "en" || saved === "zh") setLang(saved);
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(tick);
  }, []);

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

  const ago = useMemo(() => {
    if (!snapshot || !now) return "";
    const s = Math.max(0, Math.round((now - Date.parse(snapshot.generatedAt)) / 1000));
    return s < 10 ? t.justNow : s < 60 ? t.secondsAgo(s) : t.minutesAgo(Math.round(s / 60));
  }, [snapshot, now, t]);

  const degraded = snapshot && (snapshot.sources.quota === "error" || snapshot.sources.usage === "error");

  const pools = snapshot?.pools ?? [];
  const supportedPools = pools.filter((pool) => pool.supported);
  const unsupportedPools = pools.filter((pool) => !pool.supported);

  return (
    <main className="mx-auto flex w-full max-w-[1360px] flex-col px-4 pb-8 pt-7 sm:px-6 sm:pt-10 lg:h-dvh lg:min-h-[640px] lg:overflow-hidden lg:px-8 lg:pb-6 lg:pt-6">
      <header className="mb-5 flex shrink-0 items-end justify-between gap-4 lg:mb-4">
        <div className="min-w-0">
          <h1 className="truncate text-[26px] font-semibold tracking-tight sm:text-[28px]">{snapshot?.title ?? "服务状态"}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px]" style={{ color: "var(--ink-3)" }}>
            <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: degraded ? "var(--warn)" : "var(--accent)" }} />
            <span>
              {t.updated} {ago}
            </span>
            <span className="hidden sm:inline">· {t.footer(snapshot?.cacheSeconds ?? 60)}</span>
          </p>
        </div>
        <button
          onClick={toggleLang}
          className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] transition hover:opacity-80"
          style={{ color: "var(--ink-2)", background: "var(--track)" }}
          aria-label="language"
        >
          {lang === "zh" ? "EN" : "中"}
        </button>
      </header>

      {degraded ? (
        <p className="mb-3 shrink-0 text-[13px]" style={{ color: "var(--warn)" }}>
          {t.sourceDown}
        </p>
      ) : null}

      {supportedPools.length > 0 || unsupportedPools.length > 0 ? (
        <section className="mb-5 shrink-0 lg:mb-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {supportedPools.map((pool) => (
              <PoolCard key={`${pool.provider}:${pool.providerType}`} pool={pool} t={t} now={now} />
            ))}
          </div>
          {unsupportedPools.length > 0 ? (
            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 px-1 text-[12px]" style={{ color: "var(--ink-3)" }}>
              {unsupportedPools.map((pool) => (
                <span key={pool.providerType}>
                  {providerName(pool.providerType)} · {t.available} {pool.available}/{pool.total} · {t.noQuota}
                </span>
              ))}
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-4">
        {snapshot?.usage ? (
          <UsageSection usage={snapshot.usage} showCost={snapshot.showCost} t={t} lang={lang} />
        ) : (
          <section className="panel flex items-center justify-center px-5 py-10 text-[14px]" style={{ color: "var(--ink-3)" }}>
            {t.noUsage}
          </section>
        )}
        <AccountsCard accounts={snapshot?.accounts ?? []} pools={pools} t={t} now={now} />
      </div>

      <footer className="mt-8 text-center text-[12px] sm:hidden" style={{ color: "var(--ink-3)" }}>
        {t.footer(snapshot?.cacheSeconds ?? 60)}
      </footer>
    </main>
  );
}

function AccountsCard({ accounts, pools, t, now }: { accounts: PublicAccount[]; pools: ProviderPool[]; t: Dict; now: number }) {
  const groups = groupAccounts(accounts);
  return (
    <section className="panel flex flex-col overflow-hidden lg:min-h-0">
      <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-4">
        <h2 className="text-[15px] font-medium" style={{ color: "var(--ink-2)" }}>
          {t.accountList}
        </h2>
        <span className="num text-[12px]" style={{ color: "var(--ink-3)" }}>
          {accounts.length}
        </span>
      </div>
      {accounts.length > 0 ? (
        <div className="scroll-area max-h-[70vh] min-h-0 flex-1 lg:max-h-none">
          {groups.map(([type, list]) => {
            const pool = pools.find((p) => p.providerType === type);
            return (
              <div key={type}>
                <div
                  className="sticky top-0 z-10 flex items-center justify-between px-5 py-1.5 text-[12px]"
                  style={{ background: "var(--panel-solid)", color: "var(--ink-3)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }}
                >
                  <span className="font-medium" style={{ color: "var(--ink-2)" }}>
                    {providerName(type)}
                  </span>
                  {pool ? (
                    <span>
                      {t.available} <span className="num" style={{ color: "var(--ink)" }}>{pool.available}</span>/{pool.total}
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
        <p className="px-5 py-8 text-center text-[14px]" style={{ color: "var(--ink-3)" }}>
          {t.noAccounts}
        </p>
      )}
    </section>
  );
}

function PoolCard({ pool, t, now }: { pool: ProviderPool; t: Dict; now: number }) {
  const reset = countdown(pool.nextResetAt, now, t);
  const pct = pool.remainingPercent;
  return (
    <div className="panel px-4 py-3.5 sm:px-5 sm:py-4 lg:py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-medium sm:text-[14px]">{providerName(pool.providerType)}</span>
        <span className="shrink-0 text-[12px]" style={{ color: "var(--ink-3)" }}>
          <span className="num" style={{ color: "var(--ink)" }}>{pool.available}</span>/{pool.total}
        </span>
      </div>
      <div className="mt-2 flex items-baseline gap-1">
        <span className="num text-[28px] font-semibold leading-none sm:text-[30px]">{pct === null ? "–" : Math.round(pct)}</span>
        <span className="text-[13px]" style={{ color: "var(--ink-3)" }}>
          % {t.remaining}
        </span>
      </div>
      <div className="track mt-3 h-1.5">
        <div className="h-full rounded-full transition-all" style={{ width: `${pct ?? 0}%`, background: tone(pct ?? 0) }} />
      </div>
      <p className="mt-2 h-4 truncate text-[11.5px]" style={{ color: "var(--ink-3)" }}>
        {reset ? `${t.nextReset} · ${reset}` : ""}
      </p>
    </div>
  );
}

const groupAccounts = (accounts: PublicAccount[]) => {
  const groups = new Map<string, PublicAccount[]>();
  for (const account of accounts) groups.set(account.providerType, [...(groups.get(account.providerType) ?? []), account]);
  return [...groups.entries()];
};

const STATUS_COLOR: Record<AccountStatus, string> = {
  ok: "var(--accent)",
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
    <div className="px-5 py-3" style={{ borderTop: first ? "none" : "1px solid var(--line)", opacity: dim ? 0.6 : 1 }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[14px] font-medium">{account.alias}</span>
          {account.plan ? (
            <span className="shrink-0 rounded-md px-1.5 py-px text-[11px]" style={{ background: "var(--track)", color: "var(--ink-2)" }}>
              {account.plan}
            </span>
          ) : null}
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-[12px]" style={{ color: "var(--ink-2)" }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[account.status] }} />
          {t.status[account.status]}
        </span>
      </div>
      {account.windows.length > 0 ? (
        <div className="mt-2.5 grid grid-cols-1 gap-x-5 gap-y-2.5 sm:grid-cols-3">
          {account.windows.map((w) => {
            const reset = countdown(w.resetsAt, now, t);
            return (
              <div key={w.id} className="min-w-0">
                <div className="mb-1 flex items-baseline justify-between gap-2 text-[12px]">
                  <span className="truncate" style={{ color: "var(--ink-2)" }}>
                    {windowLabel(w, t)}
                  </span>
                  <span className="num shrink-0" style={{ color: "var(--ink)" }}>
                    {Math.round(w.remainingPercent)}%
                  </span>
                </div>
                <div className="track h-1">
                  <div className="h-full rounded-full" style={{ width: `${w.remainingPercent}%`, background: tone(w.remainingPercent) }} />
                </div>
                <div className="mt-1 h-3.5 truncate text-[11px] leading-[14px]" style={{ color: "var(--ink-3)" }}>
                  {reset ? `${reset}${t.resetsIn}` : w.resetsAt === null && w.usedPercent === 0 ? t.notStarted : ""}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function UsageSection({
  usage,
  showCost,
  t,
  lang,
}: {
  usage: NonNullable<PublicSnapshot["usage"]>;
  showCost: boolean;
  t: Dict;
  lang: Lang;
}) {
  const [range, setRange] = useState<RangeKey>("24h");
  const [metric, setMetric] = useState<Metric>("tokens");
  const data = usage[range];
  const metrics: Metric[] = showCost ? ["requests", "tokens", "cost"] : ["requests", "tokens"];
  const fmt = (m: Metric, v: number) => (m === "cost" ? money(v) : compact(v, lang));

  return (
    <section className="panel flex flex-col overflow-hidden lg:min-h-0">
      <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-4">
        <h2 className="text-[15px] font-medium" style={{ color: "var(--ink-2)" }}>
          {t.usage}
        </h2>
        <div className="seg" role="group">
          {(["24h", "7d", "30d"] as RangeKey[]).map((key) => (
            <button key={key} aria-pressed={range === key} onClick={() => setRange(key)}>
              {key}
            </button>
          ))}
        </div>
      </div>
      <div className="shrink-0 px-5">
        <div className={`grid gap-2 ${showCost ? "grid-cols-3" : "grid-cols-2"}`}>
          {metrics.map((m) => {
            const value = m === "cost" ? (data.cost ?? 0) : data[m];
            return (
              <button
                key={m}
                onClick={() => setMetric(m)}
                className="min-w-0 rounded-xl px-3 py-2 text-left transition"
                style={{ background: metric === m ? "var(--accent-soft)" : "transparent" }}
              >
                <div className="truncate text-[12px]" style={{ color: "var(--ink-3)" }}>
                  {t[m]}
                </div>
                <div className="num mt-0.5 truncate text-[22px] font-semibold">{fmt(m, value)}</div>
              </button>
            );
          })}
        </div>
        <Chart data={data} metric={metric} range={range} lang={lang} fmt={(v) => fmt(metric, v)} empty={t.noUsage} />
      </div>
      {data.models.length > 0 ? <Models data={data} metric={metric} t={t} fmt={(v) => fmt(metric, v)} /> : <div className="pb-4" />}
    </section>
  );
}

function Chart({
  data,
  metric,
  range,
  lang,
  fmt,
  empty,
}: {
  data: UsageRange;
  metric: Metric;
  range: RangeKey;
  lang: Lang;
  fmt: (v: number) => string;
  empty: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const values = data.points.map((p) => (metric === "cost" ? (p.cost ?? 0) : p[metric]));
  const max = Math.max(...values, 0);
  if (data.points.length === 0 || max === 0)
    return (
      <div className="mt-3 flex h-36 items-center justify-center text-[13px] lg:h-[clamp(80px,calc(100dvh-680px),240px)]" style={{ color: "var(--ink-3)" }}>
        {empty}
      </div>
    );

  const label = (ms: number) => {
    const d = new Date(ms);
    return range === "24h"
      ? `${String(d.getHours()).padStart(2, "0")}:00`
      : lang === "zh"
        ? `${d.getMonth() + 1}/${d.getDate()}`
        : d.toLocaleDateString("en", { month: "short", day: "numeric" });
  };
  const ticks = [0, Math.floor((values.length - 1) / 2), values.length - 1];
  const active = hover ?? values.length - 1;
  const gap = values.length > 20 ? 0.25 : 0.35;

  return (
    <div className="mt-3">
      <div className="mb-1.5 flex items-baseline justify-between text-[12px]" style={{ color: "var(--ink-3)" }}>
        <span>{label(data.points[active]!.t)}</span>
        <span className="num" style={{ color: "var(--ink)" }}>
          {fmt(values[active]!)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${values.length} 100`}
        preserveAspectRatio="none"
        className="block h-36 w-full lg:h-[clamp(80px,calc(100dvh-680px),240px)]"
        onMouseLeave={() => setHover(null)}
      >
        <line x1="0" y1="100" x2={values.length} y2="100" stroke="var(--line)" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
        {values.map((v, i) => {
          const h = (v / max) * 94;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)}>
              <rect x={i} y="0" width="1" height="100" fill="transparent" />
              <rect
                x={i + gap / 2}
                y={100 - Math.max(h, v > 0 ? 1 : 0)}
                width={1 - gap}
                height={Math.max(h, v > 0 ? 1 : 0)}
                rx="0.12"
                fill="var(--accent)"
                opacity={i === active ? 1 : 0.42}
              />
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex justify-between text-[11px]" style={{ color: "var(--ink-3)" }}>
        {ticks.map((i, idx) => (
          <span key={idx}>{label(data.points[i]!.t)}</span>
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
    <div className="mt-4 flex min-h-0 flex-1 flex-col border-t" style={{ borderColor: "var(--line)" }}>
      <div className="shrink-0 px-5 pb-2 pt-3 text-[12px]" style={{ color: "var(--ink-3)" }}>
        {t.byModel}
      </div>
      <div className="scroll-area min-h-0 flex-1 px-5 pb-4">
        <div className="grid grid-cols-1 gap-x-8 gap-y-2.5 sm:grid-cols-2">
          {sorted.map((row) => (
            <div key={row.model} className="min-w-0 text-[13px]">
              <div className="mb-1 flex items-baseline justify-between gap-3">
                <span className="truncate" style={{ color: "var(--ink-2)" }}>
                  {row.model === "other" ? t.other : row.model}
                </span>
                <span className="num shrink-0" style={{ color: "var(--ink)" }}>
                  {fmt(row.v)}
                </span>
              </div>
              <div className="track h-1">
                <div className="h-full rounded-full" style={{ width: `${(row.v / total) * 100}%`, background: "var(--accent)", opacity: 0.7 }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
