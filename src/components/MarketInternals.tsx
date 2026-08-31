// 🧭 SPY Market Internals — leadership, breadth, confirmation and sector
// reversal risk. Describes the QUALITY of the current move, not a prediction.

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchInternals, type InternalsSnapshot } from "@/lib/internals.functions";
import { analyzeInternals, leadershipTrend } from "@/lib/market-internals";
import type { Tone } from "@/lib/level-watch";
import { getSessionState } from "@/lib/market-session";
import { useFuturesQuote } from "@/lib/useFuturesQuote";
import { fmtCTFull, fmtCTCompact } from "@/lib/format-ct";
import { SESSION_LABEL, spyBadge, sourceLabel, type SpyPrice } from "@/lib/spy-session";

type Props = { marketOpen?: boolean; spy?: SpyPrice | null };

const pct = (v: number | null | undefined, d = 2) =>
  v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;

const tone = (v: number | null | undefined) =>
  v == null ? "text-muted-foreground" : v > 0.05 ? "text-emerald-500" : v < -0.05 ? "text-rose-500" : "text-muted-foreground";

const TONE_ICON: Record<Tone, string> = { GREEN: "🟢", RED: "🔴", NEUTRAL: "⚪" };
const TONE_TEXT: Record<Tone, string> = {
  GREEN: "text-emerald-500",
  RED: "text-rose-500",
  NEUTRAL: "text-muted-foreground",
};


function Bar({ score }: { score: number }) {
  const color = score >= 75 ? "bg-emerald-500" : score >= 55 ? "bg-lime-500" : score >= 40 ? "bg-amber-500" : "bg-rose-500";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div className={`h-full ${color}`} style={{ width: `${Math.max(2, Math.min(100, score))}%` }} />
    </div>
  );
}

export function MarketInternalsCard({ marketOpen = true, spy: spySession = null }: Props) {
  const fn = useServerFn(fetchInternals);
  const [showWhy, setShowWhy] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const historyRef = useRef<{ t: number; breadthUp: number; megaAligned: number; quality: number }[]>([]);

  const q = useQuery<InternalsSnapshot>({
    queryKey: ["market-internals"],
    queryFn: () => fn(),
    refetchInterval: marketOpen ? 60_000 : 300_000,
    staleTime: 45_000,
    retry: 1,
  });

  const session = useMemo(() => getSessionState(), [q.dataUpdatedAt]);
  const cashLive = session.cashLive;
  const es = useFuturesQuote("ES=F", session.futuresLive);

  const data = useMemo(() => {
    if (!q.data) return null;
    return analyzeInternals({
      quotes: q.data.quotes,
      features: q.data.features,
      daily: q.data.daily,
      perps: q.data.perps,
      session,
      updatedAt: q.data.updatedAt,
    });

  }, [q.data, session]);

  const lastCashTs = useMemo(() => {
    const ts = q.data?.quotes?.["SPY"]?.ts ?? null;
    if (ts == null) return null;
    return new Date(ts > 1e12 ? ts : ts * 1000).toISOString();
  }, [q.data]);

  const trend = useMemo(() => {
    if (!data) return null;
    const t = Date.parse(data.updatedAt) || Date.now();
    const h = historyRef.current;
    if (!h.length || t - h[h.length - 1].t > 45_000) {
      h.push({ t, breadthUp: data.breadth.up, megaAligned: data.megaAligned.aligned, quality: data.trendQuality.score });
      if (h.length > 60) h.shift();
    }
    return leadershipTrend(h);
  }, [data]);

  return (
    <section className="rounded-lg border border-border bg-card p-3">
      <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold tracking-wide text-foreground">🧭 SPY MARKET INTERNALS</h2>
          {spySession?.live && spySession.price != null ? (
            <span
              className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
              title={sourceLabel(spySession.source)}
            >
              <span className="font-semibold text-emerald-500">{spyBadge(spySession)}</span>{" "}
              {spySession.price.toFixed(2)}{" "}
              <span className={tone(spySession.sessionChangePct)}>{pct(spySession.sessionChangePct)}</span>
              {spySession.sessionHigh != null && spySession.sessionLow != null && (
                <span className="ml-1">
                  H {spySession.sessionHigh.toFixed(2)} / L {spySession.sessionLow.toFixed(2)}
                </span>
              )}
              {spySession.ts && <span className="ml-1">· {fmtCTCompact(spySession.ts)}</span>}
            </span>
          ) : (
            <span
              className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
              title={spySession ? sourceLabel(spySession.source) : undefined}
            >
              <span className="font-semibold text-amber-500">
                {spySession ? spyBadge(spySession) : "SPY"}
              </span>{" "}
              {spySession?.price != null
                ? spySession.price.toFixed(2)
                : data?.spy.price != null && !spySession
                  ? data.spy.price.toFixed(2)
                  : "—"}{" "}
              <span className={tone(spySession?.sessionChangePct ?? data?.spy.changePct ?? null)}>
                {pct(spySession?.sessionChangePct ?? data?.spy.changePct ?? null)}
              </span>
            </span>
          )}
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
              cashLive ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500"
            }`}
          >
            {cashLive ? "Cash market open" : "Cash market closed"}
          </span>
        </div>
        <span className="text-[10px] text-muted-foreground">
          {q.isFetching ? "updating…" : data ? fmtCTFull(data.updatedAt) : ""}
        </span>
      </header>

      <p className="mb-2 text-[10px] text-muted-foreground">
        Cash session: {cashLive ? "OPEN" : "CLOSED"} · SPY tape:{" "}
        {spySession?.overnightSessionOpen
          ? "OVERNIGHT — OPEN"
          : spySession
            ? SESSION_LABEL[spySession.scheduledSession].toUpperCase()
            : "—"}
        {spySession && !spySession.isActualSpyPrice && spySession.overnightSessionOpen
          ? " · actual overnight SPY quote unavailable from current feed"
          : spySession && !spySession.live
            ? " (no fresh SPY print)"
            : ""}
        {spySession && !spySession.live && spySession.regularPrice != null
          ? ` · regular ref ${spySession.regularPrice.toFixed(2)}`
          : spySession?.live && spySession.session !== "REGULAR" && spySession.regularPrice != null
            ? ` · regular ref ${spySession.regularPrice.toFixed(2)}`
            : ""}
      </p>


      <p className="mb-2 text-[10px] text-muted-foreground">
        {session.label} · ES/MES {session.futuresLive ? "live" : session.futures === "BREAK" ? "daily break" : "closed"} · S&amp;P perp live
        24/7
        {!cashLive && lastCashTs ? ` · last cash tick ${fmtCTCompact(lastCashTs)}` : ""}
      </p>

      {q.isError && <p className="text-[11px] text-rose-500">Internals unavailable right now.</p>}
      {!data && !q.isError && <p className="text-[11px] text-muted-foreground">Loading internals…</p>}

      {data && (
        <div className="space-y-3">
          {/* ---------------- Leadership & Breadth ---------------- */}
          <div className="rounded-md border border-border/60 p-2">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                {cashLive ? "Leadership & Breadth" : "Last Cash Session · Leadership & Breadth"}
              </span>
              <span className="text-[11px] font-semibold text-foreground">{data.leadershipLabel}</span>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="text-[10px] uppercase text-muted-foreground">Top Contributors (weight × move)</div>
                {data.contributors.length === 0 && <div className="text-[11px] text-muted-foreground">None positive</div>}
                {data.contributors.map((c) => (
                  <div key={c.symbol} className="flex items-baseline justify-between text-[11px]">
                    <span className="font-medium text-foreground">{c.symbol}</span>
                    <span className="text-muted-foreground">
                      {c.weightPct.toFixed(1)}% × <span className={tone(c.changePct)}>{pct(c.changePct)}</span> ={" "}
                      <span className="font-medium text-emerald-500">+{c.pp.toFixed(3)}pp</span>
                    </span>
                  </div>
                ))}
                {data.detractors.map((c) => (
                  <div key={c.symbol} className="flex items-baseline justify-between text-[11px]">
                    <span className="font-medium text-foreground">{c.symbol}</span>
                    <span className="text-muted-foreground">
                      {c.weightPct.toFixed(1)}% × <span className={tone(c.changePct)}>{pct(c.changePct)}</span> ={" "}
                      <span className="font-medium text-rose-500">{c.pp.toFixed(3)}pp</span>
                    </span>
                  </div>
                ))}
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{cashLive ? "Mega-cap alignment" : "Last cash session mega-cap alignment"}</span>
                  <span className="font-medium">{data.megaAligned.aligned}/{data.megaAligned.total}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">{cashLive ? "Sector breadth" : "Last cash session sector breadth"}</span>
                  <span className="font-medium">
                    <span className="text-emerald-500">{data.breadth.up}↑</span> /{" "}
                    <span className="text-rose-500">{data.breadth.down}↓</span> / {data.breadth.flat}→
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Strongest / Weakest</span>
                  <span className="font-medium">
                    {data.breadth.strongest?.symbol ?? "—"} / {data.breadth.weakest?.symbol ?? "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">QQQ confirmation</span>
                  <span className="font-medium">
                    {data.qqq.verdict === "CONFIRMS" ? "✅ Confirms" : data.qqq.verdict === "DIVERGENCE" ? "⚠️ Divergence" : "➖ Flat"}{" "}
                    <span className={tone(data.qqq.changePct)}>{pct(data.qqq.changePct)}</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Concentration</span>
                  <span className="font-medium">
                    {data.concentration.level}
                    {data.concentration.symbol ? ` · ${data.concentration.symbol} ${data.concentration.sharePct.toFixed(0)}%` : ""}
                  </span>
                </div>
              </div>
            </div>

            {data.concentration.note && (
              <p className="mt-1.5 text-[10px] text-amber-500">⚠️ {data.concentration.note}</p>
            )}

            <div className="mt-2">
              <div className="mb-1 flex items-baseline justify-between text-[11px]">
                <span className="text-muted-foreground">{cashLive ? "Trend Quality" : "Last Cash Session Trend Quality"}</span>
                <span className="font-semibold text-foreground">
                  {data.trendQuality.score}/100 · {data.trendQuality.label}
                </span>
              </div>
              <Bar score={data.trendQuality.score} />
              <p className="mt-1.5 text-[11px] text-foreground">{data.statusLine}</p>
              {trend && (
                <p className="text-[10px] text-muted-foreground">
                  {trend.state === "WEAKENING" ? "📉" : trend.state === "STRENGTHENING" ? "📈" : "➖"} Leadership {trend.state.toLowerCase()} — {trend.note}
                </p>
              )}
              <button
                type="button"
                onClick={() => setShowWhy((v) => !v)}
                className="mt-1 text-[10px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {showWhy ? "Hide scoring" : "Why this score?"}
              </button>
              {showWhy && (
                <div className="mt-1 space-y-0.5 rounded bg-muted/40 p-1.5">
                  {data.trendQuality.parts.map((p) => (
                    <div key={p.label} className="flex justify-between text-[10px]">
                      <span className="text-muted-foreground">{p.label} ({p.value})</span>
                      <span className="font-medium">+{p.points}</span>
                    </div>
                  ))}
                  <p className="pt-1 text-[10px] text-muted-foreground">
                    Weights estimated from live market caps ({data.weightsSource === "fallback" ? "fallback table in use" : "live"}). Trend
                    Quality measures participation behind the current move — it is not a forecast.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* ---------------- Live feeds while cash is closed ---------------- */}
          {!cashLive && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-2">
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-500">
                  {session.futuresLive ? "Live Now — Futures & Perps" : "Weekend Live — 24/7 Perps"}
                </span>
                <span className="rounded bg-emerald-500/15 px-1 py-px text-[9px] font-semibold uppercase text-emerald-500">Live</span>
              </div>
              <div className="space-y-1 text-[11px]">
                {session.futuresLive && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">ES/MES futures (primary)</span>
                    <span className="font-medium">
                      {es.data ? es.data.price.toFixed(2) : "—"}{" "}
                      <span className={tone(es.data?.overnightPct ?? null)}>{pct(es.data?.overnightPct ?? null)}</span>
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    S&amp;P perp 24/7 {session.futuresLive ? "(supplementary)" : "(price discovery)"}
                  </span>
                  <span className="font-medium">
                    {data.perp.ctx?.mark?.toFixed(1) ?? "—"}{" "}
                    <span className={tone(data.perp.changePct)}>{pct(data.perp.changePct)}</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Implied SPY (from perp)</span>
                  <span className="font-medium">{data.perp.impliedPrice?.toFixed(2) ?? "—"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">NVDA perp 24/7</span>
                  <span className="font-medium">
                    {data.nvda.perp.ctx?.mark?.toFixed(2) ?? "—"}{" "}
                    <span className={tone(data.nvda.perp.changePct)}>{pct(data.nvda.perp.changePct)}</span>
                  </span>
                </div>
                <p className="pt-0.5 text-[10px] text-muted-foreground">
                  {session.futuresLive
                    ? "Futures carry the confirmation weight while cash is closed; the perp is supplementary."
                    : "Weekend sentiment only — perps are not official SPX or NVDA prices."}
                </p>
              </div>
            </div>
          )}

          {/* ---------------- NVDA focus + 24/7 S&P perp ---------------- */}
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-md border border-border/60 p-2">
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  NVDA Cash{!cashLive && <span className="ml-1 text-amber-500">· last cash session</span>}
                </span>
                <span className="text-[11px] font-semibold text-foreground">
                  {data.nvda.price?.toFixed(2) ?? "—"}{" "}
                  <span className={tone(data.nvda.changePct)}>{pct(data.nvda.changePct)}</span>
                </span>
              </div>
              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Index impact</span>
                  <span className="font-medium">
                    {data.nvda.weightPct == null ? "—" : `${data.nvda.weightPct.toFixed(1)}% wt`} ·{" "}
                    <span className={tone(data.nvda.pp)}>
                      {data.nvda.pp == null ? "—" : `${data.nvda.pp >= 0 ? "+" : ""}${data.nvda.pp.toFixed(3)}pp`}
                    </span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Share of mega-cap move</span>
                  <span className="font-medium">{data.nvda.sharePct.toFixed(0)}%</span>
                </div>
                {data.nvda.levelNote && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Nearest level</span>
                    <span className="font-medium">{data.nvda.levelNote}</span>
                  </div>
                )}
                <p className="pt-0.5 text-[11px] text-foreground">{data.nvda.roleLabel}</p>
                {!cashLive && (
                  <p className="text-[10px] text-amber-500">
                    Last regular-session quote — not a live NVDA stock price.
                  </p>
                )}
                {cashLive && data.nvda.perp.ctx && (
                  <p className="text-[10px] text-muted-foreground">
                    24/7 NVDA perp {pct(data.nvda.perp.changePct)} ·{" "}
                    {data.nvda.perp.verdict === "CONFIRMS"
                      ? "✅ confirms cash"
                      : data.nvda.perp.verdict === "DIVERGENCE"
                        ? "⚠️ diverging from cash"
                        : "➖ flat"}
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-md border border-border/60 p-2">
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  S&amp;P Perp (24/7, Hyperliquid)
                </span>
                <span className="text-[11px] font-semibold text-foreground">
                  {data.perp.ctx?.mark?.toFixed(1) ?? "—"}{" "}
                  <span className={tone(data.perp.changePct)}>{pct(data.perp.changePct)}</span>
                </span>
              </div>
              {!data.perp.ctx ? (
                <p className="text-[11px] text-muted-foreground">{data.perp.note}</p>
              ) : (
                <div className="space-y-1 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Implied SPY</span>
                    <span className="font-medium">
                      {data.perp.impliedPrice == null ? "—" : data.perp.impliedPrice.toFixed(2)}
                      {data.perp.impliedGap != null && (
                        <span className={tone(data.perp.impliedGap)}>
                          {" "}
                          ({data.perp.impliedGap >= 0 ? "+" : ""}
                          {data.perp.impliedGap.toFixed(2)})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Cash agreement</span>
                    <span className="font-medium">
                      {data.perp.verdict === "CONFIRMS"
                        ? "✅ Confirms"
                        : data.perp.verdict === "DIVERGENCE"
                          ? "⚠️ Divergence"
                          : "➖ Flat"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Funding (annualized)</span>
                    <span className="font-medium">
                      {data.perp.ctx.fundingAnnualPct == null ? "—" : `${data.perp.ctx.fundingAnnualPct.toFixed(1)}%`} ·{" "}
                      {data.perp.positioning}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Premium vs oracle</span>
                    <span className="font-medium">
                      {data.perp.ctx.premiumPct == null ? "—" : `${data.perp.ctx.premiumPct >= 0 ? "+" : ""}${data.perp.ctx.premiumPct.toFixed(3)}%`}
                    </span>
                  </div>
                  <p className="pt-0.5 text-[10px] text-muted-foreground">{data.perp.note}</p>
                </div>
              )}
            </div>
          </div>

          {/* ---------------- Sector Reversal Watch (time-based levels only) -------- */}
          <div className="rounded-md border border-border/60 p-2">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Sector Reversal Watch</span>
              {cashLive && data.levelWatch.length > 4 && (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="text-[10px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  {showAll ? "Show top" : "View all"}
                </button>
              )}
            </div>

            {!cashLive && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-amber-500">⏸ Paused — Cash Market Closed</p>
                <p className="text-[10px] text-muted-foreground">
                  Sector ETFs and NVDA cash are not trading, so no new reversal, breakout or breakdown signals are generated.
                  Levels stay tracked and resume at the 8:30 AM CT open.
                </p>
                {data.nvda.perp.ctx && (
                  <p className="text-[10px] text-muted-foreground">
                    Perp vs cash level estimate: NVDA 24/7 perp {pct(data.nvda.perp.changePct)} vs last cash close — weekend context
                    only, the cash stock has not moved.
                  </p>
                )}
                {data.levelWatch.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAll((v) => !v)}
                    className="text-[10px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >
                    {showAll ? "Hide last cash session" : "View Last Cash Session"}
                  </button>
                )}
              </div>
            )}

            {cashLive && data.levelWatch.length === 0 && (
              <p className="text-[11px] text-muted-foreground">No sector or NVDA level in play right now.</p>
            )}

            <div className={`space-y-1 ${!cashLive && !showAll ? "hidden" : "mt-1"}`}>
              {!cashLive && (
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Last cash session signals</p>
              )}
              {(showAll ? data.levelWatch : data.levelWatch.slice(0, 4)).map((s) => {
                const open = expanded === s.symbol;
                return (
                  <div key={s.symbol} className="rounded border border-border/40">
                    <button
                      type="button"
                      onClick={() => setExpanded(open ? null : s.symbol)}
                      className="flex w-full items-center justify-between gap-2 px-1.5 py-1 text-left"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span>{TONE_ICON[s.tone]}</span>
                        <span className="text-[11px] font-medium text-foreground">{s.symbol}</span>
                        <span className={`truncate text-[10px] ${TONE_TEXT[s.tone]}`}>{s.headline}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-[10px] text-muted-foreground">
                        {s.isDriver && <span className="rounded bg-muted px-1 py-px">driver</span>}
                        {s.distancePct != null && (
                          <span>
                            {s.distancePct >= 0 ? "+" : ""}
                            {s.distancePct.toFixed(2)}%
                          </span>
                        )}
                      </span>
                    </button>
                    {open && (
                      <div className="space-y-0.5 border-t border-border/40 px-2 py-1.5 text-[10px] text-muted-foreground">
                        <div>
                          {s.name} · S&amp;P weight {(s.spWeight * 100).toFixed(1)}% · drives {s.driverSharePct.toFixed(0)}% of today&apos;s sector move
                        </div>
                        {s.reasons.map((r) => (
                          <div key={r}>• {r}</div>
                        ))}
                        {s.allLevels.slice(0, 6).map((l) => (
                          <div key={l.label}>
                            {l.label} {l.price.toFixed(2)} ({l.distancePct >= 0 ? "+" : ""}
                            {l.distancePct.toFixed(2)}%)
                          </div>
                        ))}
                        {s.partial && <div>Daily history unavailable — intraday high/low only.</div>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {!q.data?.barsAvailable && (
              <p className="mt-1.5 text-[10px] text-muted-foreground">
                Daily history is temporarily rate-limited — level detection is running on the live session high/low only.
              </p>
            )}
            {data.partial.length > 0 && (
              <p className="mt-1 text-[10px] text-muted-foreground">Missing quotes: {data.partial.join(", ")}</p>
            )}
          </div>

        </div>
      )}
    </section>
  );
}
