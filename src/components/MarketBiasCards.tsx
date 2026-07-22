// Compact "Positioning Bias" + "Gamma Regime" summary cards.
// Directional bias and gamma regime are intentionally shown as SEPARATE
// concepts — positive gamma is a volatility read, not a bullish call.
//
// Scope + bias are OWNED BY THE PARENT (InstitutionalDashboard) so this card
// and BiasFlipLevels evaluate the exact same rows, timeframe, and result at
// the live spot. Do not recompute bias here.

import { useState } from "react";
import {
  describeGammaRegime,
  type BiasClassification,
  type BiasConfidence,
  type BiasContributor,
  type ExpScope,
  type MarketBiasResult,
} from "@/lib/market-bias";
import type { DealerImpact } from "@/lib/institutional-analysis";
import { fmtCTFull } from "@/lib/format-ct";

type Props = {
  bias: MarketBiasResult;
  dealer: DealerImpact;
  scope: ExpScope;
  onScopeChange: (s: ExpScope) => void;
  latestDate: string | null;
  latestCapturedAt?: string | null;
  priorCapturedAt?: string | null;
};

function classificationTone(c: BiasClassification): string {
  switch (c) {
    case "Bullish":
      return "border-emerald-500/50 bg-emerald-500/15 text-emerald-300";
    case "Slightly Bullish":
      return "border-emerald-500/30 bg-emerald-500/5 text-emerald-200";
    case "Slightly Bearish":
      return "border-rose-500/30 bg-rose-500/5 text-rose-200";
    case "Bearish":
      return "border-rose-500/50 bg-rose-500/15 text-rose-300";
    default:
      return "border-border bg-secondary text-muted-foreground";
  }
}

function confidenceTone(c: BiasConfidence): string {
  switch (c) {
    case "High":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "Medium":
      return "border-sky-500/40 bg-sky-500/10 text-sky-300";
    case "Low":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    default:
      return "border-border bg-secondary text-muted-foreground";
  }
}

function regimeTone(label: "Stabilizing" | "Mixed" | "Volatility-supportive"): string {
  if (label === "Stabilizing") return "border-sky-500/40 bg-sky-500/10 text-sky-300";
  if (label === "Volatility-supportive") return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  return "border-border bg-secondary text-muted-foreground";
}

function ContributorRow({ c }: { c: BiasContributor }) {
  const tone = c.side === "bull" ? "text-emerald-300" : "text-rose-300";
  return (
    <div className="flex items-start justify-between gap-2 py-0.5 text-[11px]">
      <div className="min-w-0">
        <div className="font-mono">
          {c.symbol} {c.strike}{" "}
          <span className="text-muted-foreground">({c.expiration})</span>
        </div>
        <div className="text-muted-foreground">{c.reason}</div>
      </div>
      <div className={`whitespace-nowrap font-mono ${tone}`}>
        {c.weighted > 0 ? "+" : ""}
        {c.weighted.toFixed(2)}
      </div>
    </div>
  );
}

export function MarketBiasCards({ bias, dealer, scope, onScopeChange, latestDate, latestCapturedAt, priorCapturedAt }: Props) {
  const [showWhy, setShowWhy] = useState(false);
  const [showRegime, setShowRegime] = useState(false);
  const regime = describeGammaRegime(dealer);
  const scoreDisplay = bias.insufficientReason ? "—" : bias.score;
  const topReasons = bias.reasons.slice(0, 3);

  return (
    <div className="grid gap-2 md:grid-cols-2">
      {/* ============== Positioning Bias ============== */}
      <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-semibold leading-tight">Positioning Bias</h3>
          <div className="flex overflow-hidden rounded-md border border-border text-[10px]">
            {(["intraday", "weekly", "monthly"] as const).map((s) => (
              <button
                key={s}
                onClick={() => onScopeChange(s)}
                className={`px-1.5 py-0.5 transition ${
                  scope === s
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary text-muted-foreground hover:text-foreground"
                }`}
              >
                {s === "intraday" ? "Intraday" : s === "weekly" ? "Weekly" : "Monthly"}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${classificationTone(bias.classification)}`}
          >
            {bias.classification}
          </span>
          <span className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[11px] font-mono">
            {scoreDisplay}
            <span className="text-muted-foreground">/100</span>
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${confidenceTone(bias.confidence)}`}
          >
            {bias.confidence}
          </span>
        </div>

        {!bias.insufficientReason && (
          <div className="relative h-1.5 w-full overflow-hidden rounded bg-secondary">
            <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
            <div
              className={`absolute inset-y-0 ${bias.score >= 50 ? "bg-emerald-500/70 left-1/2" : "bg-rose-500/70 right-1/2"}`}
              style={{ width: `${Math.abs(bias.score - 50)}%` }}
            />
          </div>
        )}

        {topReasons.length > 0 && (
          <ul className="space-y-0.5 text-[11px] text-foreground">
            {topReasons.map((r, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="text-muted-foreground">•</span>
                <span>{r}</span>
              </li>
            ))}
          </ul>
        )}

        <button
          onClick={() => setShowWhy((v) => !v)}
          className="text-[10px] font-semibold uppercase tracking-wide text-primary hover:underline"
        >
          {showWhy ? "Hide details" : "Why?"}
        </button>

        {showWhy && (
          <div className="space-y-2 rounded border border-border/60 bg-secondary/20 px-2 py-1.5 text-[11px]">
            <div>
              <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                Top bullish contributors
              </div>
              {bias.topBull.length ? bias.topBull.map((c, i) => (
                <ContributorRow key={`b${i}`} c={c} />
              )) : <div className="text-muted-foreground">None</div>}
            </div>
            <div>
              <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-300">
                Top bearish contributors
              </div>
              {bias.topBear.length ? bias.topBear.map((c, i) => (
                <ContributorRow key={`s${i}`} c={c} />
              )) : <div className="text-muted-foreground">None</div>}
            </div>
            <div className="space-y-0.5 border-t border-border/40 pt-1 font-mono text-[10px] text-muted-foreground">
              <div>
                OI-driven, distance-weighted · never uses Net GEX for direction
              </div>
              <div>
                Most important nearby strike:{" "}
                {bias.mostImportantStrike
                  ? `${bias.mostImportantStrike.symbol} ${bias.mostImportantStrike.strike} (${bias.mostImportantStrike.reason})`
                  : "—"}
              </div>
              <div>
                Nearest instability zone:{" "}
                {dealer.largestNegGex
                  ? `${dealer.largestNegGex.symbol} ${dealer.largestNegGex.strike} (largest −Δ Net GEX)`
                  : "—"}
              </div>
              <div>Current snapshot: {latestCapturedAt ? fmtCTFull(latestCapturedAt) : latestDate ?? "—"}</div>
              {priorCapturedAt && (
                <div>Previous snapshot: {fmtCTFull(priorCapturedAt)}</div>
              )}
              <div>
                Weighted totals: bull {bias.bullTotal} · bear {bias.bearTotal} · agreement{" "}
                {(bias.agreementPct * 100).toFixed(0)}% · usable nearby strikes {bias.usableStrikeCount}
              </div>
              <div>
                Factors: baseSignal × distanceWeight × magnitudeWeight × expirationWeight
              </div>
              <div className="italic">
                Positioning bias suggests — not guaranteed direction, support, or resistance.
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ============== Gamma Regime ============== */}
      <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-semibold leading-tight">Gamma Regime</h3>
          <span
            className={`rounded border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${regimeTone(regime.label)}`}
          >
            {regime.label}
          </span>
        </div>
        <p className="text-[11px] leading-snug text-foreground">{regime.explanation}</p>
        <button
          onClick={() => setShowRegime((v) => !v)}
          className="text-[10px] font-semibold uppercase tracking-wide text-primary hover:underline"
        >
          {showRegime ? "Hide details" : "Why?"}
        </button>
        {showRegime && (
          <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 text-[10px] text-muted-foreground space-y-1">
            <p>Volatility character · independent of direction.</p>
            <p className="italic">
              A stabilizing regime is not inherently bullish; a volatility-supportive regime is not
              inherently bearish.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
