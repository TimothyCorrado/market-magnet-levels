// ⚡ Market Catalysts — compact scheduled-event awareness card.
// Sized to sit alongside the Positioning Bias card without adding scroll.

import { useEffect, useMemo, useState } from "react";
import {
  buildCatalystView,
  catalystStatus,
  countdown,
  ENVIRONMENT_ICON,
  ENVIRONMENT_TOOLTIP,
  fmtCatalystDow,
  fmtCatalystTime,
  fmtCatalystTimeLong,
  impactDot,
  impactStars,
  impactTone,
  RISK_ICON,
  type Catalyst,
  type CatalystRisk,
  type MarketEnvironmentLevel,
} from "@/lib/market-catalysts";

import {
  computeTradeTiming,
  fmtClockCT,
  TIMING_DISCLAIMER,
  TIMING_ICON,
  TIMING_TONE,
  untilLabel,
  type StrategyType,
  type TradeTiming,
} from "@/lib/trade-timing";

import { fmtCTFull } from "@/lib/format-ct";
import { earningsToCatalysts, forexToCatalysts } from "@/lib/market-catalysts";
import { getEarningsCalendar } from "@/lib/earnings.functions";
import { getForexCalendar } from "@/lib/forex-calendar.functions";
import { useQuery } from "@tanstack/react-query";

function envTone(level: MarketEnvironmentLevel): string {
  switch (level) {
    case "High Volatility Expected":
      return "text-rose-300";
    case "Elevated Volatility":
    case "Post-Event Adjustment":
      return "text-orange-300";
    case "Waiting Mode":
      return "text-amber-300";
    default:
      return "text-emerald-300";
  }
}

function riskTone(r: CatalystRisk): string {

  switch (r) {
    case "Extreme":
      return "border-rose-500/60 bg-rose-500/20 text-rose-200";
    case "Very High":
      return "border-rose-500/40 bg-rose-500/10 text-rose-300";
    case "High":
      return "border-orange-500/40 bg-orange-500/10 text-orange-300";
    case "Moderate":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    default:
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  }
}

function Tooltip({ c, updated }: { c: Catalyst; updated: Date }) {
  return (
    <div className="pointer-events-none absolute left-0 top-full z-30 mt-1 hidden w-72 rounded-md border border-border bg-popover p-2 text-[10px] leading-relaxed text-popover-foreground shadow-lg group-hover:block">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-semibold text-foreground">{c.title}</span>
        <span className={`text-[9px] ${impactTone(c.impact)}`}>{impactStars(c.impact)}</span>
      </div>
      <div className="text-[9px] uppercase tracking-wide text-muted-foreground">{c.category}</div>
      <div className="mt-0.5 text-muted-foreground">{c.description}</div>
      <div className="mt-1.5 font-medium text-foreground">Release Time</div>
      <div className="text-muted-foreground">
        {fmtCatalystTimeLong(c)}{" "}
        <span className={c.official ? "text-emerald-400" : "text-amber-400"}>
          {c.official ? "Official scheduled time" : "Estimated"}
        </span>
      </div>
      {c.econ && (
        <div className="mt-1 text-muted-foreground">
          <span className="text-foreground">{c.econ.impact} impact</span> · {c.econ.currency}
          {" · "}Prev {c.econ.previous ?? "—"} · Fcst {c.econ.forecast ?? "—"} · Act{" "}
          {c.econ.actual ?? "—"}
          <div className={c.econ.verification === "conflict" ? "text-amber-300" : "text-muted-foreground"}>
            {c.econ.verification === "verified"
              ? "✓ Cross-checked against the official government schedule"
              : c.econ.verification === "conflict"
                ? "⚠ Calendar conflict — verification required"
                : "Official cross-check not available"}
          </div>
        </div>
      )}
      {c.earnings && (
        <div className="text-muted-foreground">
          {c.earnings.sessionLabel} ·{" "}
          <span className="text-foreground">{c.earnings.timeStatus.replace(/_/g, " ")}</span>
        </div>
      )}
      <div className="mt-1.5 font-medium text-foreground">Typical Historical Move</div>
      <div className="flex gap-3 text-muted-foreground">
        <span>SPY <span className="text-foreground">{c.spyMove}</span></span>
        <span>QQQ <span className="text-foreground">{c.qqqMove}</span></span>
      </div>
      <div className="mt-1.5 font-medium text-foreground">Primary Assets</div>
      <div className="text-muted-foreground">{c.assets.join(" · ")}</div>
      <div className="mt-1.5 text-muted-foreground">
        Source: <span className="text-foreground">{c.source}</span>
      </div>
      {c.verification && (
        <>
          <div className="text-muted-foreground">
            Official date:{" "}
            <span className="text-foreground">
              {c.verification.officialDate} · {c.verification.officialTime}
            </span>
          </div>
          <div className="text-emerald-400">
            ✓ Verified {fmtCTFull(new Date(c.verification.verifiedAt))}
          </div>
          <div className="truncate text-muted-foreground">{c.verification.sourceUrl}</div>
          {c.verification.note && (
            <div className="text-muted-foreground">{c.verification.note}</div>
          )}
        </>
      )}
      {c.earnings && (
        <>
          <div className="truncate text-muted-foreground">
            URL: <span className="text-foreground">{c.earnings.sourceUrl}</span>
          </div>
          <div className="text-muted-foreground">
            Verified at: {fmtCTFull(new Date(c.earnings.verifiedAt))}
          </div>
        </>
      )}

      <div className="text-muted-foreground">Updated: {fmtCTFull(updated)}</div>
      <div className="mt-1 text-[9px] italic text-muted-foreground">
        Historical ranges are educational estimates and not predictions.
      </div>
    </div>
  );
}

function TimingTooltip({ timing, now }: { timing: TradeTiming; now: Date }) {
  return (
    <div className="pointer-events-none absolute left-0 top-full z-30 mt-1 hidden w-80 rounded-md border border-border bg-popover p-2 text-[10px] leading-relaxed text-popover-foreground shadow-lg group-hover:block">
      <div className="text-[11px] font-semibold text-foreground">
        {TIMING_ICON[timing.state]} {timing.state}
      </div>
      <div className="mt-0.5 text-muted-foreground">{timing.reason}</div>
      {timing.windows && timing.windows.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 text-muted-foreground">
          {timing.windows.map((w) => (
            <li key={w}>• {w}</li>
          ))}
        </ul>
      )}


      <div className="mt-1.5 font-medium text-foreground">Next Major Catalyst</div>
      <div className="text-muted-foreground">
        {timing.nextCatalyst
          ? `${timing.nextCatalyst.title} · ${fmtClockCT(timing.nextCatalyst.at)} · ${untilLabel(timing.nextCatalyst.at, now)}`
          : "None scheduled nearby"}
      </div>

      <div className="mt-1.5 font-medium text-foreground">Session &amp; Liquidity</div>
      <div className="text-muted-foreground">{timing.liquidity}</div>

      <div className="mt-1.5 font-medium text-foreground">
        Theta — {timing.theta.band} ({timing.theta.label})
      </div>
      <div className="text-muted-foreground">{timing.theta.note}</div>
      <div className="mt-0.5 italic text-muted-foreground">
        Decay is not perfectly constant; it varies with time of day, weekends, holidays, and event pricing.
      </div>

      <div className="mt-1.5 font-medium text-foreground">Extended-Hours Availability</div>
      <div className="text-muted-foreground">{timing.extendedHours}</div>

      <div className="mt-1.5 font-medium text-foreground">Overnight Gap Risk</div>
      <div className="text-muted-foreground">{timing.overnightRisk}</div>

      <div className="mt-1.5 font-medium text-foreground">Implied-Volatility Risk</div>
      <div className="text-muted-foreground">{timing.ivRisk}</div>

      {timing.score != null && (
        <>
          <div className="mt-1.5 font-medium text-foreground">
            Timing Quality {timing.score}/100 — {timing.scoreLabel}
          </div>
          {timing.positives.length > 0 && (
            <div className="text-emerald-300">+ {timing.positives.join(" · ")}</div>
          )}
          {timing.negatives.length > 0 && (
            <div className="text-rose-300">− {timing.negatives.join(" · ")}</div>
          )}
          <div className="italic text-muted-foreground">
            Market-mechanics score only. It is never combined with directional probability.
          </div>
        </>
      )}

      {timing.missing.length > 0 && (
        <div className="mt-1.5 text-amber-300">Missing / unreliable: {timing.missing.join(" · ")}</div>
      )}

      <div className="mt-1.5 text-muted-foreground">
        Suggested next review: <span className="text-foreground">{timing.nextReview}</span>
        {timing.nextReviewNote ? ` — ${timing.nextReviewNote}` : ""}
      </div>
      <div className="text-muted-foreground">Data last updated: {fmtCTFull(now)}</div>
      <div className="mt-1 text-[9px] italic text-muted-foreground">{TIMING_DISCLAIMER}</div>
    </div>
  );
}

function Row({ c, now }: { c: Catalyst; now: Date }) {
  const status = catalystStatus(c, now);
  const soon = status === "upcoming" && c.at.getTime() - now.getTime() <= 3600_000;
  return (
    <div
      className={`group relative flex items-center gap-2 rounded px-1.5 py-[3px] text-[11px] hover:bg-secondary/60 ${
        status === "live"
          ? "bg-rose-500/10 ring-1 ring-rose-500/30"
          : soon
            ? "bg-amber-500/10 ring-1 ring-amber-500/30"
            : ""
      }`}
    >
      <span className="shrink-0 text-[10px]">{impactDot(c.impact)}</span>
      <span className="w-[96px] shrink-0 truncate tabular-nums text-muted-foreground">
        {fmtCatalystTime(c)}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">{c.title}</span>
      <span className="shrink-0 text-[9px] text-muted-foreground">
        {c.econ
          ? c.econ.verification === "conflict"
            ? "⚠ CONFLICT"
            : c.econ.impact.toUpperCase()
          : c.estimated
            ? "ESTIMATED"
            : "EARNINGS"}
      </span>
      <span className={`hidden shrink-0 text-[9px] sm:inline ${impactTone(c.impact)}`}>
        {impactStars(c.impact)}
      </span>
      <span
        className={`w-[62px] shrink-0 text-right font-bold tabular-nums ${
          status === "live" ? "text-rose-300" : "text-foreground"
        }`}
      >
        {countdown(c, now)}
      </span>
      <Tooltip c={c} updated={now} />
    </div>
  );
}

function VolStars({ n }: { n: number }) {
  return <span className={impactTone(n)}>{impactStars(n)}</span>;
}

const SIX_HOURS = 6 * 3600_000;

export function MarketCatalystsCard() {
  const [now, setNow] = useState(() => new Date());
  const [showDone, setShowDone] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [dte, setDte] = useState(5);
  const [strategy, setStrategy] = useState<StrategyType>("long_premium");

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 10_000);
    return () => clearInterval(id);
  }, []);

  // Live, verified earnings dates. Refetched at startup, every six hours, and
  // on manual refresh. Stale records are replaced, never merged.
  const earningsQuery = useQuery({
    queryKey: ["earnings-calendar"],
    queryFn: () => getEarningsCalendar(),
    staleTime: SIX_HOURS,
    refetchInterval: SIX_HOURS,
    refetchOnWindowFocus: true,
  });

  // Forex-style economic calendar — the single source of truth for macro
  // event dates/times. Nothing is inferred: if it fails, no macro is shown.
  const econQuery = useQuery({
    queryKey: ["forex-calendar"],
    queryFn: () => getForexCalendar(),
    staleTime: SIX_HOURS,
    refetchInterval: SIX_HOURS,
    refetchOnWindowFocus: true,
  });

  const ctDay = useMemo(
    () =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Chicago",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now),
    [now],
  );
  // Central-Time midnight rollover invalidates the day's classification.
  useEffect(() => {
    earningsQuery.refetch();
    econQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctDay]);

  const econAvailable = econQuery.data?.available ?? false;
  const econProvider = econQuery.data?.provider ?? "Forex Calendar";
  const econUpdated = econQuery.data?.fetchedAt ? new Date(econQuery.data.fetchedAt) : null;
  const conflicts = (econQuery.data?.events ?? []).filter((e) => e.verification === "conflict");
  const macro = useMemo(
    () => forexToCatalysts(econQuery.data?.events ?? []),
    [econQuery.data],
  );

  const earningsAvailable = earningsQuery.data?.available ?? false;
  const earnings = useMemo(
    () => (earningsQuery.data?.available ? earningsToCatalysts(earningsQuery.data.records, now) : []),
    [earningsQuery.data, now],
  );

  const view = useMemo(
    () => buildCatalystView(now, { showAll, earnings, all: macro }),
    [now, showAll, earnings, macro],
  );

  const timing = useMemo(
    // SPX is the app's primary index product and has a supported overnight
    // (Cboe global trading hours) session, so timing is not capped at 3:00 PM CT.
    () => computeTradeTiming(view.allEvents, { symbol: "SPX", dte, strategy }, now),
    [view.allEvents, dte, strategy, now],
  );

  useEffect(() => {
    if (import.meta.env.DEV && view.debug.length > 0) {
      // dev-only classification trace; never rendered in the production UI
      console.table(view.debug);
    }
  }, [view.debug]);

  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">⚡ Market Catalysts</h3>
        <div className="group relative flex items-center gap-1.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground">Catalyst Risk</span>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${riskTone(view.risk)}`}>
            {RISK_ICON[view.risk]} {view.risk}
          </span>
          {view.riskReasons.length > 0 && (
            <div className="pointer-events-none absolute right-0 top-full z-30 mt-1 hidden w-60 rounded-md border border-border bg-popover p-2 text-[10px] text-popover-foreground shadow-lg group-hover:block">
              <div className="font-semibold text-foreground">Why {view.risk}</div>
              <ul className="mt-0.5 space-y-0.5 text-muted-foreground">
                {view.riskReasons.map((r) => (
                  <li key={r}>• {r}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {/* Market Environment — historical context, never a directional call */}
      <div className="group relative mt-1.5 rounded border border-border/60 bg-secondary/30 px-1.5 py-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground">
            Market Environment
          </span>
          <span className={`text-[10px] font-semibold ${envTone(view.environment.level)}`}>
            {ENVIRONMENT_ICON[view.environment.level]} {view.environment.level}
          </span>
        </div>
        <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground">
          {view.environment.note}
        </div>
        <div className="pointer-events-none absolute left-0 top-full z-30 mt-1 hidden w-64 rounded-md border border-border bg-popover p-2 text-[10px] leading-relaxed text-popover-foreground shadow-lg group-hover:block">
          {ENVIRONMENT_TOOLTIP}
        </div>
      </div>

      {/* Trade Timing Window — mechanics only, never directional */}
      <div className="mt-1.5 rounded border border-border/60 bg-secondary/30 px-1.5 py-1">
        <div className="flex items-center justify-between gap-2">
          <div className="group relative flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-[9px] uppercase tracking-wide text-muted-foreground">
              Trade Timing Window
            </span>
            <span className={`truncate text-[10px] font-semibold ${TIMING_TONE[timing.state]}`}>
              {TIMING_ICON[timing.state]} {timing.state}
            </span>
            <TimingTooltip timing={timing} now={now} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <select
              value={dte}
              onChange={(e) => setDte(Number(e.target.value))}
              className="rounded border border-border bg-background px-1 py-[1px] text-[9px] text-muted-foreground"
              aria-label="Days to expiration"
            >
              {[0, 1, 3, 5, 9, 14, 21, 30, 45].map((d) => (
                <option key={d} value={d}>{d} DTE</option>
              ))}
            </select>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as StrategyType)}
              className="rounded border border-border bg-background px-1 py-[1px] text-[9px] text-muted-foreground"
              aria-label="Strategy type"
            >
              <option value="long_premium">Long premium</option>
              <option value="short_premium">Short premium</option>
            </select>
          </div>
        </div>
        <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground">
          {timing.reason}
        </div>
        {timing.windows && timing.windows.length > 0 && (
          <ul className="mt-0.5 space-y-0.5 text-[9px] leading-snug text-muted-foreground">
            {timing.windows.map((w) => (
              <li key={w}>• {w}</li>
            ))}
          </ul>
        )}

        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9px] text-muted-foreground">
          <span>
            <span className="uppercase tracking-wide">Next Review:</span>{" "}
            <span className="text-foreground">{timing.nextReview}</span>
          </span>
          {timing.score != null && (
            <span>
              <span className="uppercase tracking-wide">Timing Quality:</span>{" "}
              <span className="text-foreground tabular-nums">{timing.score}/100</span> — {timing.scoreLabel}
            </span>
          )}
        </div>
        <div className="mt-1 grid grid-cols-1 gap-0.5 border-t border-border/50 pt-1 text-[9px] leading-snug text-muted-foreground sm:grid-cols-2">
          <div>
            <span className="uppercase tracking-wide">Theta</span>{" "}
            <span className="text-amber-300">⏳ {timing.theta.label}</span>
          </div>
          <div>
            <span className="uppercase tracking-wide">Session</span>{" "}
            <span className="text-foreground">{timing.session.phase}</span> ·{" "}
            {timing.session.betterWindow}
          </div>
        </div>
      </div>


      {/* Why + expected volatility */}

      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px]">
        <div className="min-w-0 text-muted-foreground">
          <span className="text-foreground">Why:</span>{" "}
          {view.riskReasons.slice(0, 2).join(" · ") || "—"}
        </div>
        <div className="group relative flex shrink-0 items-center gap-2">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground">Exp. Vol</span>
          <span className="tabular-nums text-muted-foreground">
            SPY <VolStars n={view.volatility.spy} />
          </span>
          <span className="tabular-nums text-muted-foreground">
            QQQ <VolStars n={view.volatility.qqq} />
          </span>
          <div className="pointer-events-none absolute right-0 top-full z-30 mt-1 hidden w-60 rounded-md border border-border bg-popover p-2 text-[10px] text-popover-foreground shadow-lg group-hover:block">
            <div className="font-semibold text-foreground">Expected Volatility (next 24h)</div>
            <div className="mt-0.5 text-muted-foreground">
              Historical event-day ranges — SPY{" "}
              <span className="text-foreground">{view.volatility.spyRange}</span>, QQQ{" "}
              <span className="text-foreground">{view.volatility.qqqRange}</span>
            </div>
            <div className="mt-1 text-muted-foreground">
              Driven by: {view.volatility.drivers.join(" · ") || "—"}
            </div>
            <div className="mt-1 italic text-muted-foreground">
              Educational historical estimates, not predictions.
            </div>
          </div>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between">
        <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Today</span>
        <button
          onClick={() => setShowAll((s) => !s)}
          className="text-[9px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {showAll ? "Market-moving only" : `Show all events${view.hiddenCount ? ` (${view.hiddenCount})` : ""}`}
        </button>
      </div>
      <div className="mt-0.5">
        {view.todayUpcoming.length === 0 ? (
          <div className="px-1.5 py-1 text-[11px] text-muted-foreground">
            No major scheduled catalysts remaining today.
          </div>
        ) : (
          view.todayUpcoming.slice(0, 5).map((c) => <Row key={c.id} c={c} now={now} />)
        )}
      </div>

      {view.todayCompleted.length > 0 && (
        <div className="mt-1">
          <button
            onClick={() => setShowDone((s) => !s)}
            className="px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
          >
            {showDone ? "▾" : "▸"} Completed Today ({view.todayCompleted.length})
          </button>
          {showDone && (
            <div className="mt-0.5 opacity-60">
              {view.todayCompleted.map((c) => (
                <div
                  key={c.id}
                  className="group relative flex items-center gap-2 px-1.5 py-[2px] text-[11px]"
                >
                  <span className="text-[10px]">{impactDot(c.impact)}</span>
                  <span className="w-[96px] shrink-0 truncate tabular-nums text-muted-foreground">
                    {fmtCatalystTime(c)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground line-through">{c.title}</span>
                  <span className="shrink-0 text-[9px] text-muted-foreground">Completed</span>
                  <Tooltip c={c} updated={now} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mt-2 border-t border-border pt-1.5 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
        Upcoming
      </div>
      <div className="mt-0.5">
        {view.upcoming.length === 0 ? (
          <div className="px-1.5 py-1 text-[11px] text-muted-foreground">No major events scheduled.</div>
        ) : (
          view.upcoming.map((c) => (
            <div
              key={c.id}
              className="group relative flex items-center gap-2 rounded px-1.5 py-[3px] text-[11px] hover:bg-secondary/60"
            >
              <span className="w-[26px] shrink-0 text-muted-foreground">{fmtCatalystDow(c)}</span>
              <span className="shrink-0 text-[10px]">{impactDot(c.impact)}</span>
              <span className="min-w-0 flex-1 truncate text-foreground">{c.title}</span>
              <span className={`hidden shrink-0 text-[9px] sm:inline ${impactTone(c.impact)}`}>
                {impactStars(c.impact)}
              </span>
              <span className="w-[86px] shrink-0 text-right tabular-nums text-muted-foreground">
                {fmtCatalystTime(c)}
              </span>
              <Tooltip c={c} updated={now} />
            </div>
          ))
        )}
      </div>

      {!econAvailable && !econQuery.isLoading && (
        <div className="mt-1.5 rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-1 text-[10px] text-rose-300">
          Economic calendar temporarily unavailable.
        </div>
      )}
      {econAvailable && conflicts.length > 0 && (
        <div className="mt-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-1 text-[10px] text-amber-300">
          Calendar conflict — verification required ({conflicts.map((c) => c.title).join(", ")})
        </div>
      )}

      {!earningsAvailable && !earningsQuery.isLoading && (
        <div className="mt-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-1 text-[10px] text-amber-300">
          Earnings schedule temporarily unavailable
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 text-[9px] leading-snug text-muted-foreground">
        <span>
          Economic Source: <span className="text-foreground">{econProvider}</span> · USD events only
        </span>
        <span>Updated: {econUpdated ? fmtCTFull(econUpdated) : "—"}</span>
      </div>
      <div className="mt-0.5 text-[9px] leading-snug text-muted-foreground">
        All times America/Chicago (CT), converted from the calendar feed&apos;s own timestamps.
        Economic events come only from the calendar feed — never inferred. Corporate earnings are
        tracked separately and may be estimated unless officially published.
      </div>
    </div>
  );
}
