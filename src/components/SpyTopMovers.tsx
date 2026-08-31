// SPY TOP MOVERS — which individual stocks are moving SPY the most right now.
// Ranked by estimated index contribution (weight x move), never by raw % move.

import { useMemo, useState } from "react";
import {
  computeTopMovers,
  moverSession,
  sessionMovePct,
  type MoverQuote,
  type Mover,
} from "@/lib/top-movers";
import { fmtCTCompact } from "@/lib/format-ct";

const IMPACT_TIP =
  "Estimated contribution to the S&P 500's percentage move based on the stock's current index weight and daily percentage move.";

const pct = (v: number | null | undefined, d = 2) =>
  v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;

const pp = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(3)}pp`;

const tone = (v: number) => (v > 0 ? "text-emerald-500" : v < 0 ? "text-rose-500" : "text-muted-foreground");

function moverTitle(m: Mover) {
  return `${m.symbol}\nWeight: ${m.weightPct.toFixed(2)}%\nMove: ${pct(m.changePct)}\nEstimated contribution: ${pp(m.pp)}`;
}

export function SpyTopMovers({
  quotes,
  updatedAt,
}: {
  quotes: Record<string, MoverQuote>;
  updatedAt: string;
}) {
  const [showMore, setShowMore] = useState(false);

  const result = useMemo(() => {
    const mode = moverSession();
    return computeTopMovers({
      quotes,
      spyChangePct: sessionMovePct(quotes["SPY"], mode),
      mode,
      updatedAt,
    });
  }, [quotes, updatedAt]);

  const rows = showMore ? result.movers.slice(0, 15) : result.movers.slice(0, 5);

  return (
    <div className="rounded-md border border-border/60 p-2">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground">SPY Top Movers</span>
        <span
          className={`rounded px-1 py-px text-[9px] font-semibold uppercase ${
            result.available ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500"
          }`}
          title={result.sessionLabel}
        >
          {result.available ? (result.mode === "REGULAR" ? "Live" : result.sessionLabel) : "Closed"}
        </span>
      </div>

      {!result.available ? (
        <p className="text-[11px] text-amber-500">{result.unavailableNote ?? "Cash Stocks Closed"}</p>
      ) : (
        <>
          <div className="grid grid-cols-[auto_1fr_1fr_auto] items-baseline gap-x-2 text-[10px] uppercase tracking-wide text-muted-foreground">
            <span />
            <span className="text-right">Move</span>
            <span className="text-right" title={IMPACT_TIP}>
              SPY Impact ⓘ
            </span>
            <span />
          </div>

          <div className="mt-0.5 space-y-0.5">
            {rows.map((m) => (
              <div
                key={m.symbol}
                title={moverTitle(m)}
                className="grid grid-cols-[auto_1fr_1fr_auto] items-baseline gap-x-2 text-[11px]"
              >
                <span className="font-medium text-foreground">{m.symbol}</span>
                <span className={`text-right ${tone(m.changePct)}`}>{pct(m.changePct)}</span>
                <span className={`text-right font-medium ${tone(m.pp)}`}>{pp(m.pp)}</span>
                <span className="flex items-center gap-1">
                  <span>{m.pp >= 0 ? "🟢" : "🔴"}</span>
                  {m.impact !== "MODERATE" && (
                    <span className="rounded bg-muted px-1 py-px text-[9px] uppercase text-muted-foreground">
                      {m.impact}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>

          {result.topDriver && (
            <p className="mt-1.5 text-[10px] text-muted-foreground">
              Top SPY Driver:{" "}
              <span className="font-semibold text-foreground">{result.topDriver.symbol}</span>{" "}
              {result.offsetting || result.topDriver.spyMoveSharePct == null
                ? "· Major SPY driver"
                : `· ~${Math.abs(result.topDriver.spyMoveSharePct).toFixed(0)}% of the current SPY move`}
            </p>
          )}

          <div className="mt-1 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              className="text-[10px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {showMore ? "Show top 5" : "View More"}
            </button>
            {rows[0]?.ts && (
              <span className="text-[9px] text-muted-foreground">{fmtCTCompact(new Date(rows[0].ts).toISOString())}</span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
