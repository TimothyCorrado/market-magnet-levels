// Bias Flip Levels — simplified.
// Shows only the nearest MEANINGFUL upward and downward classification
// transitions from the live-spot baseline. Uses persistence smoothing
// (transition must hold for ≥3 consecutive virtual-price samples) and a
// minimum score delta (≥3 pts) so tiny threshold oscillations are ignored.
//
// At delta = 0 the parent's baselineBias is used verbatim — no re-scoring.
// Debug table is dev-only, behind a toggle.

import { useMemo, useState } from "react";
import {
  computeMarketBias,
  type BiasClassification,
  type ExpScope,
  type MarketBiasResult,
} from "@/lib/market-bias";
import type { PositioningChange } from "@/lib/positioning-diff";
import { fmtCTCompact } from "@/lib/format-ct";

type Props = {
  scopedChanges: PositioningChange[];
  baselineBias: MarketBiasResult;
  scope: ExpScope;
  spySpot: number | null;
  spxSpot: number | null;
  hasSpot: boolean;
  isStale: boolean;
  latestDate: string | null;
  latestCapturedAt?: string | null;
};

const CLASS_ORDER: BiasClassification[] = [
  "Bearish",
  "Slightly Bearish",
  "Neutral / No Clear Bias",
  "Slightly Bullish",
  "Bullish",
];

function classTone(c: BiasClassification): string {
  switch (c) {
    case "Bullish":
      return "border-emerald-500/50 bg-emerald-500/15 text-emerald-300";
    case "Slightly Bullish":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";
    case "Slightly Bearish":
      return "border-rose-500/30 bg-rose-500/10 text-rose-200";
    case "Bearish":
      return "border-rose-500/50 bg-rose-500/15 text-rose-300";
    default:
      return "border-amber-500/30 bg-amber-500/10 text-amber-200";
  }
}

function shortLabel(c: BiasClassification): string {
  return c === "Neutral / No Clear Bias" ? "Neutral" : c;
}

function scopeLabel(s: ExpScope): string {
  if (s === "intraday") return "Intraday";
  if (s === "weekly") return "Weekly";
  return "Monthly";
}

function virtualize(
  changes: PositioningChange[],
  spyBase: number | null,
  spxBase: number | null,
  spyDelta: number,
): PositioningChange[] {
  const spySpot = spyBase != null ? spyBase + spyDelta : null;
  const spxSpot = spxBase != null ? spxBase + spyDelta * 10 : null;
  const out: PositioningChange[] = new Array(changes.length);
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const isSpx = c.symbol.toUpperCase() === "SPX";
    const s = isSpx ? spxSpot : spySpot;
    out[i] = {
      ...c,
      spotToday: s,
      distanceFromSpot: s != null ? c.strike - s : c.distanceFromSpot,
    };
  }
  return out;
}

type Sample = { price: number; delta: number; result: MarketBiasResult };

type StableTransition = {
  direction: "up" | "down";
  fromClass: BiasClassification;
  toClass: BiasClassification;
  atPrice: number;
  distance: number;
  sample: Sample;
  confidence: "High" | "Medium" | "Low";
  reason: string;
};

const PERSISTENCE = 3;
const MIN_SCORE_DELTA = 3;

function dominantReason(
  prev: MarketBiasResult,
  next: MarketBiasResult,
  direction: "up" | "down",
): string {
  const nextIdx = CLASS_ORDER.indexOf(next.classification);
  const prevIdx = CLASS_ORDER.indexOf(prev.classification);
  const bullDelta = next.bullTotal - prev.bullTotal;
  const bearDelta = next.bearTotal - prev.bearTotal;
  const moreBearish = nextIdx < prevIdx;
  if (moreBearish) {
    if (bearDelta > Math.abs(bullDelta))
      return `Bearish exposure ${direction === "up" ? "above" : "below"} spot becomes more influential.`;
    if (bullDelta < 0)
      return `Weighted bullish flow weakens as spot ${direction === "up" ? "rises" : "falls"}.`;
  } else if (nextIdx > prevIdx) {
    if (bullDelta > Math.abs(bearDelta))
      return `Bullish exposure ${direction === "up" ? "above" : "below"} spot becomes more influential.`;
    if (bearDelta < 0)
      return `Bearish weighting fades as spot ${direction === "up" ? "rises" : "falls"}.`;
  }
  const top = next.contributors[0];
  return top
    ? `Dominant nearby signal: ${top.reason} at ${top.symbol} ${top.strike}.`
    : "Nearby positioning weighting shifts across the threshold.";
}

function confidenceFor(
  sample: Sample,
  distance: number,
  rangeMax: number,
): "High" | "Medium" | "Low" {
  const total = sample.result.bullTotal + sample.result.bearTotal;
  const strikes = sample.result.usableStrikeCount;
  if (distance <= rangeMax * 0.25 && total >= 6 && strikes >= 8) return "High";
  if (distance <= rangeMax * 0.6 && total >= 3 && strikes >= 5) return "Medium";
  return "Low";
}

/**
 * Find the nearest meaningful transition scanning outward from `zeroIdx`.
 * Requires PERSISTENCE consecutive samples in the new class AND either a
 * major-class change or a score delta >= MIN_SCORE_DELTA.
 */
function findStableTransition(
  samples: Sample[],
  zeroIdx: number,
  baseline: Sample,
  direction: "up" | "down",
  rangeMax: number,
): StableTransition | null {
  const step = direction === "up" ? 1 : -1;
  const baseClass = baseline.result.classification;
  const baseScore = baseline.result.insufficientReason ? 50 : baseline.result.score;

  for (let i = zeroIdx + step; direction === "up" ? i < samples.length : i >= 0; i += step) {
    const s = samples[i];
    if (s.result.classification === baseClass) continue;

    // Peek ahead PERSISTENCE samples in the same direction; all must share
    // the new classification.
    let stable = true;
    for (let k = 0; k < PERSISTENCE; k++) {
      const j = i + k * step;
      if (j < 0 || j >= samples.length) {
        stable = false;
        break;
      }
      if (samples[j].result.classification !== s.result.classification) {
        stable = false;
        break;
      }
    }
    if (!stable) continue;

    const nextScore = s.result.insufficientReason ? baseScore : s.result.score;
    const scoreDelta = Math.abs(nextScore - baseScore);
    const majorChange = s.result.classification !== baseClass;
    if (!(majorChange || scoreDelta >= MIN_SCORE_DELTA)) continue;

    const dist = Math.abs(s.delta);
    return {
      direction,
      fromClass: baseClass,
      toClass: s.result.classification,
      atPrice: s.price,
      distance: dist,
      sample: s,
      confidence: confidenceFor(s, dist, rangeMax),
      reason: dominantReason(baseline.result, s.result, direction),
    };
  }
  return null;
}

export function BiasFlipLevels({
  scopedChanges,
  baselineBias,
  scope,
  spySpot,
  spxSpot,
  hasSpot,
  isStale,
  latestDate,
  latestCapturedAt,
}: Props) {
  const primarySpot = spySpot;
  const rangeMax = 10;
  const step = 0.25;
  const isDev = import.meta.env.DEV;
  const [showDebug, setShowDebug] = useState(false);

  const analysis = useMemo(() => {
    if (!hasSpot || primarySpot == null || scopedChanges.length === 0) return null;

    const samples: Sample[] = [];
    for (let d = -rangeMax; d <= rangeMax + 1e-9; d += step) {
      const delta = +d.toFixed(2);
      const price = +(primarySpot + delta).toFixed(2);
      let result: MarketBiasResult;
      if (Math.abs(delta) < 1e-9) {
        result = baselineBias;
      } else {
        const virt = virtualize(scopedChanges, primarySpot, spxSpot, delta);
        result = computeMarketBias({ changes: virt, hasSpot: true, isStale });
      }
      samples.push({ price, delta, result });
    }

    const zeroIdx = samples.findIndex((s) => Math.abs(s.delta) < 1e-6);
    const baseline = samples[zeroIdx] ?? samples[Math.floor(samples.length / 2)];

    const upTransition = findStableTransition(samples, zeroIdx, baseline, "up", rangeMax);
    const downTransition = findStableTransition(samples, zeroIdx, baseline, "down", rangeMax);

    let lowest = samples[0];
    let highest = samples[0];
    for (const s of samples) {
      if (s.result.insufficientReason) continue;
      if (lowest.result.insufficientReason || s.result.score < lowest.result.score) lowest = s;
      if (highest.result.insufficientReason || s.result.score > highest.result.score) highest = s;
    }

    const rangeLo = samples[0]?.price ?? primarySpot - rangeMax;
    const rangeHi = samples[samples.length - 1]?.price ?? primarySpot + rangeMax;

    return { baseline, upTransition, downTransition, samples, lowest, highest, rangeLo, rangeHi };
  }, [scopedChanges, primarySpot, spxSpot, hasSpot, isStale, baselineBias]);

  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-tight">Bias Flip Levels</h3>
          <p className="text-[10px] text-muted-foreground">
            Where the positioning model would change classification if spot moved.
          </p>
        </div>
        <div className="text-[9px] text-right font-mono text-muted-foreground leading-tight">
          <div>{scopeLabel(scope)}</div>
          <div>Snap: {latestCapturedAt ? fmtCTCompact(latestCapturedAt) : latestDate ?? "—"}</div>
        </div>
      </div>

      {!analysis ? (
        <p className="text-[11px] text-muted-foreground">
          {isStale
            ? "Data appears stale — flip levels unavailable."
            : !hasSpot
              ? "Spot price unavailable."
              : "No positioning changes to evaluate."}
        </p>
      ) : (
        <>
          <div className="grid gap-2 md:grid-cols-3">
            {/* Current */}
            <div className="rounded border border-border bg-secondary/30 px-2 py-1.5 space-y-1">
              <div className="text-[9px] uppercase tracking-wide text-muted-foreground">
                Current
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${classTone(baselineBias.classification)}`}
                >
                  {shortLabel(baselineBias.classification)}
                </span>
                <span className="font-mono text-[11px]">
                  {baselineBias.insufficientReason ? "—" : baselineBias.score}
                  <span className="text-muted-foreground">/100</span>
                </span>
              </div>
              <div className="font-mono text-[10px] text-muted-foreground">
                SPY {primarySpot?.toFixed(2)}
              </div>
            </div>

            {/* Upward */}
            <TransitionBlock label="Upward" direction="up" transition={analysis.upTransition} />

            {/* Downward */}
            <TransitionBlock
              label="Downward"
              direction="down"
              transition={analysis.downTransition}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground font-mono">
            <div>
              Tested range: SPY {analysis.rangeLo.toFixed(2)} — {analysis.rangeHi.toFixed(2)}
            </div>
            {!analysis.lowest.result.insufficientReason &&
              !analysis.highest.result.insufficientReason && (
                <div>
                  Score span: {analysis.lowest.result.score} @ {analysis.lowest.price.toFixed(2)} →{" "}
                  {analysis.highest.result.score} @ {analysis.highest.price.toFixed(2)}
                </div>
              )}
          </div>

          {isDev && (
            <div className="pt-1 border-t border-border/40">
              <button
                type="button"
                onClick={() => setShowDebug((v) => !v)}
                className="text-[10px] text-muted-foreground hover:text-foreground underline"
              >
                {showDebug ? "Hide" : "Show"} debug table ({analysis.samples.length} samples)
              </button>
              {showDebug && (
                <div className="mt-1 max-h-56 overflow-auto rounded border border-border/60 bg-secondary/20">
                  <table className="w-full text-[10px] font-mono">
                    <thead className="sticky top-0 bg-secondary/80 text-muted-foreground">
                      <tr>
                        <th className="px-1.5 py-0.5 text-left">Virt Spot</th>
                        <th className="px-1.5 py-0.5 text-right">Bull</th>
                        <th className="px-1.5 py-0.5 text-right">Bear</th>
                        <th className="px-1.5 py-0.5 text-right">Ratio</th>
                        <th className="px-1.5 py-0.5 text-right">Score</th>
                        <th className="px-1.5 py-0.5 text-left">Class</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.samples.map((s) => {
                        const isZero = Math.abs(s.delta) < 1e-6;
                        const score = s.result.insufficientReason ? null : s.result.score;
                        return (
                          <tr
                            key={s.delta}
                            className={isZero ? "bg-primary/10 font-semibold" : ""}
                          >
                            <td className="px-1.5 py-0.5">{s.price.toFixed(2)}</td>
                            <td className="px-1.5 py-0.5 text-right text-emerald-300">
                              {s.result.bullTotal.toFixed(1)}
                            </td>
                            <td className="px-1.5 py-0.5 text-right text-rose-300">
                              {s.result.bearTotal.toFixed(1)}
                            </td>
                            <td className="px-1.5 py-0.5 text-right">
                              {s.result.bullRatio.toFixed(3)}
                            </td>
                            <td className="px-1.5 py-0.5 text-right">{score ?? "—"}</td>
                            <td className="px-1.5 py-0.5">
                              {shortLabel(s.result.classification)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <p className="text-[9px] italic text-muted-foreground">
            These levels show where the positioning model changes classification as virtual spot
            changes. They do not predict where price will trade.
          </p>
        </>
      )}
    </section>
  );
}

function TransitionBlock({
  label,
  direction,
  transition,
}: {
  label: string;
  direction: "up" | "down";
  transition: StableTransition | null;
}) {
  const confTone =
    transition?.confidence === "High"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : transition?.confidence === "Medium"
        ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
        : "border-amber-500/40 bg-amber-500/10 text-amber-300";

  return (
    <div className="rounded border border-border bg-secondary/30 px-2 py-1.5 space-y-1">
      <div className="text-[9px] uppercase tracking-wide text-muted-foreground">
        {label} transition
      </div>
      {!transition ? (
        <div className="text-[11px] text-muted-foreground">
          No meaningful {direction === "up" ? "upward" : "downward"} transition within range.
        </div>
      ) : (
        <>
          <div className="text-[11px] font-semibold">
            {direction === "up" ? "Above" : "Below"} SPY {transition.atPrice.toFixed(2)}
            <span className="ml-1 text-[10px] font-normal text-muted-foreground">
              ({direction === "up" ? "+" : "−"}
              {transition.distance.toFixed(2)} pts)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${classTone(transition.toClass)}`}
            >
              {shortLabel(transition.toClass)}
            </span>
            <span className="font-mono text-[11px]">
              {transition.sample.result.insufficientReason ? "—" : transition.sample.result.score}
              <span className="text-muted-foreground">/100</span>
            </span>
            <span
              className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${confTone}`}
            >
              {transition.confidence}
            </span>
          </div>
          <div className="text-[10px] text-muted-foreground leading-snug">
            {transition.reason}
          </div>
        </>
      )}
    </div>
  );
}
