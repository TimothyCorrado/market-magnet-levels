// Bias Flip Levels — virtually shifts spot through nearby prices and reruns
// the existing Positioning Bias engine to detect classification transitions.
//
// CRITICAL: this component MUST share inputs with MarketBiasCards. The parent
// (InstitutionalDashboard) owns the scope + baseline `MarketBiasResult` and
// passes both here. At delta = 0 (live spot) we surface the parent's baseline
// verbatim — no re-scoping, no re-scoring — so the two cards always agree at
// the current price. A dev-only equality check flags any drift.
//
// This is NOT support/resistance/target/prediction — only a transparency tool
// showing where the current bias model would classify the market differently.

import { useMemo, useState } from "react";
import {
  computeMarketBias,
  type BiasClassification,
  type ExpScope,
  type MarketBiasResult,
} from "@/lib/market-bias";
import type { PositioningChange } from "@/lib/positioning-diff";

type Props = {
  /** The exact rows MarketBiasCards used for its live bias — same scope filter. */
  scopedChanges: PositioningChange[];
  /** The live-spot bias result computed by the parent. Shown as-is at delta 0. */
  baselineBias: MarketBiasResult;
  scope: ExpScope;
  spySpot: number | null;
  spxSpot: number | null;
  hasSpot: boolean;
  isStale: boolean;
  latestDate: string | null;
};

const CLASS_ORDER: BiasClassification[] = [
  "Bearish",
  "Slightly Bearish",
  "Neutral / No Clear Bias",
  "Slightly Bullish",
  "Bullish",
];

// Score thresholds must mirror the classifier in computeMarketBias.
const CLASS_LOWER: Record<BiasClassification, number> = {
  Bearish: 0,
  "Slightly Bearish": 35,
  "Neutral / No Clear Bias": 45,
  "Slightly Bullish": 55,
  Bullish: 65,
};
const CLASS_UPPER: Record<BiasClassification, number> = {
  Bearish: 34,
  "Slightly Bearish": 44,
  "Neutral / No Clear Bias": 54,
  "Slightly Bullish": 64,
  Bullish: 100,
};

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

function classDot(c: BiasClassification): string {
  if (c === "Bullish" || c === "Slightly Bullish") return "🟢";
  if (c === "Bearish" || c === "Slightly Bearish") return "🔴";
  return "🟡";
}

function shortLabel(c: BiasClassification): string {
  if (c === "Neutral / No Clear Bias") return "Neutral";
  return c;
}

function scopeLabel(s: ExpScope): string {
  if (s === "intraday") return "Intraday (nearest expiration)";
  if (s === "weekly") return "Weekly";
  return "Monthly";
}

/** Rebuild scoped changes with distanceFromSpot recomputed for a virtual SPY spot. */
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

type Sample = {
  price: number;
  delta: number;
  result: MarketBiasResult;
};

type Transition = {
  direction: "up" | "down";
  fromClass: BiasClassification;
  toClass: BiasClassification;
  atPrice: number;
  distance: number;
  sample: Sample;
  reasons: string[];
  confidence: "High" | "Medium" | "Low";
};

function classifyIdx(c: BiasClassification): number {
  return CLASS_ORDER.indexOf(c);
}

function transitionReasons(
  prev: MarketBiasResult,
  next: MarketBiasResult,
  direction: "up" | "down",
): string[] {
  const out: string[] = [];
  const bullDelta = next.bullTotal - prev.bullTotal;
  const bearDelta = next.bearTotal - prev.bearTotal;
  const nextIdx = classifyIdx(next.classification);
  const prevIdx = classifyIdx(prev.classification);
  if (nextIdx < prevIdx) {
    if (bullDelta < 0)
      out.push(
        `Weighted bullish flow drops ${Math.abs(bullDelta).toFixed(1)} as spot ${direction === "up" ? "rises" : "falls"}.`,
      );
    if (bearDelta > 0)
      out.push(`Weighted bearish flow rises ${bearDelta.toFixed(1)} at nearby strikes.`);
  } else if (nextIdx > prevIdx) {
    if (bullDelta > 0)
      out.push(
        `Weighted bullish flow rises ${bullDelta.toFixed(1)} as spot ${direction === "up" ? "rises" : "falls"}.`,
      );
    if (bearDelta < 0)
      out.push(`Weighted bearish flow drops ${Math.abs(bearDelta).toFixed(1)} at nearby strikes.`);
  }
  const top = next.contributors[0];
  if (top) {
    out.push(`Dominant nearby signal: ${top.reason} at ${top.symbol} ${top.strike}.`);
  }
  return out.slice(0, 3);
}

function confidenceFor(
  sample: Sample,
  distance: number,
  rangeMax: number,
): "High" | "Medium" | "Low" {
  const total = sample.result.bullTotal + sample.result.bearTotal;
  const near = distance <= rangeMax * 0.25;
  const mid = distance <= rangeMax * 0.6;
  const strikes = sample.result.usableStrikeCount;
  if (near && total >= 6 && strikes >= 8) return "High";
  if (mid && total >= 3 && strikes >= 5) return "Medium";
  return "Low";
}

/** Distance from current score to the nearest neighbouring classification threshold. */
function nextThresholdInfo(
  cls: BiasClassification,
  score: number,
): { direction: "down" | "up"; label: BiasClassification; boundary: number; gap: number } | null {
  const idx = classifyIdx(cls);
  const downNeighbour = CLASS_ORDER[idx - 1] ?? null;
  const upNeighbour = CLASS_ORDER[idx + 1] ?? null;
  const distDown = downNeighbour ? score - CLASS_LOWER[cls] + 1 : Infinity;
  const distUp = upNeighbour ? CLASS_UPPER[cls] - score + 1 : Infinity;
  if (!downNeighbour && !upNeighbour) return null;
  if (distDown <= distUp && downNeighbour) {
    return {
      direction: "down",
      label: downNeighbour,
      boundary: CLASS_LOWER[cls] - 1,
      gap: distDown,
    };
  }
  if (upNeighbour) {
    return {
      direction: "up",
      label: upNeighbour,
      boundary: CLASS_UPPER[cls] + 1,
      gap: distUp,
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
}: Props) {
  const primarySpot = spySpot;
  const rangeMax = 10; // SPY points
  const step = 0.25;
  const isDev = import.meta.env.DEV;
  const [showDebug, setShowDebug] = useState(false);

  const analysis = useMemo(() => {
    if (!hasSpot || primarySpot == null || scopedChanges.length === 0) return null;

    const samples: Sample[] = [];
    for (let d = -rangeMax; d <= rangeMax + 1e-9; d += step) {
      const delta = +d.toFixed(2);
      const price = +(primarySpot + delta).toFixed(2);
      // Zero-delta sample uses the baseline verbatim — same inputs, no drift.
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

    // Parity self-check: recompute at delta 0 from scoped inputs and compare
    // with tolerances — tiny float/rounding drift is NOT a meaningful mismatch.
    const parityRecalc = computeMarketBias({
      changes: virtualize(scopedChanges, primarySpot, spxSpot, 0),
      hasSpot: true,
      isStale,
    });
    const approxEqual = (a: number, b: number, tolPct = 0.01) => {
      if (a === b) return true;
      const denom = Math.max(Math.abs(a), Math.abs(b), 1);
      return Math.abs(a - b) / denom <= tolPct;
    };
    const scoreDiff = Math.abs(parityRecalc.score - baselineBias.score);
    const parityOk =
      scoreDiff < 1 &&
      parityRecalc.classification === baselineBias.classification &&
      approxEqual(parityRecalc.bullTotal, baselineBias.bullTotal, 0.01) &&
      approxEqual(parityRecalc.bearTotal, baselineBias.bearTotal, 0.01);

    const transitions: Transition[] = [];

    let prev = baseline;
    for (let i = zeroIdx + 1; i < samples.length; i++) {
      const s = samples[i];
      if (s.result.classification !== prev.result.classification) {
        const dist = Math.abs(s.delta);
        transitions.push({
          direction: "up",
          fromClass: prev.result.classification,
          toClass: s.result.classification,
          atPrice: s.price,
          distance: dist,
          sample: s,
          reasons: transitionReasons(prev.result, s.result, "up"),
          confidence: confidenceFor(s, dist, rangeMax),
        });
        prev = s;
      }
    }

    prev = baseline;
    for (let i = zeroIdx - 1; i >= 0; i--) {
      const s = samples[i];
      if (s.result.classification !== prev.result.classification) {
        const dist = Math.abs(s.delta);
        transitions.push({
          direction: "down",
          fromClass: prev.result.classification,
          toClass: s.result.classification,
          atPrice: s.price,
          distance: dist,
          sample: s,
          reasons: transitionReasons(prev.result, s.result, "down"),
          confidence: confidenceFor(s, dist, rangeMax),
        });
        prev = s;
      }
    }

    // Lowest / highest modelled score across the sweep (bull-direction terms).
    let lowest = samples[0];
    let highest = samples[0];
    for (const s of samples) {
      if (s.result.insufficientReason) continue;
      if (lowest.result.insufficientReason || s.result.score < lowest.result.score) lowest = s;
      if (highest.result.insufficientReason || s.result.score > highest.result.score) highest = s;
    }

    return {
      baseline,
      transitions,
      samples,
      parityRecalc,
      parityOk,
      lowest,
      highest,
    };
  }, [scopedChanges, primarySpot, spxSpot, hasSpot, isStale, baselineBias]);

  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold leading-tight">Bias Flip Levels</h3>
          <p className="text-[10px] text-muted-foreground">
            Price levels where the current positioning model would change classification.
          </p>
        </div>
        <div className="text-[9px] text-right font-mono text-muted-foreground leading-tight">
          <div>Timeframe: {scopeLabel(scope)}</div>
          <div>Snapshot: {latestDate ?? "—"}</div>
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
          {/* Parity guard — dev only, tolerance-based. */}
          {isDev && !analysis.parityOk && (
            <div className="rounded border border-amber-500/50 bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-200 space-y-0.5">
              <div className="font-semibold uppercase tracking-wide">
                ⚠ Bias parity mismatch (dev)
              </div>
              <div className="font-mono">
                Main card → score {baselineBias.score} · {baselineBias.classification} · bull{" "}
                {baselineBias.bullTotal} · bear {baselineBias.bearTotal}
              </div>
              <div className="font-mono">
                Flip recalc → score {analysis.parityRecalc.score} ·{" "}
                {analysis.parityRecalc.classification} · bull {analysis.parityRecalc.bullTotal} ·
                bear {analysis.parityRecalc.bearTotal}
              </div>
              <div>
                Exceeds tolerance (score ≥1, class differs, or bull/bear &gt;1%). Check
                virtualize() or scopeChanges().
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded border border-border bg-secondary/30 px-2 py-1">
              <div className="text-[9px] uppercase tracking-wide text-muted-foreground">
                Current Bias
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${classTone(baselineBias.classification)}`}
                >
                  {classDot(baselineBias.classification)}{" "}
                  {shortLabel(baselineBias.classification)}
                </span>
                <span className="font-mono text-[11px]">
                  {baselineBias.insufficientReason ? "—" : baselineBias.score}
                  <span className="text-muted-foreground">/100</span>
                </span>
              </div>
            </div>
            <div className="rounded border border-border bg-secondary/30 px-2 py-1">
              <div className="text-[9px] uppercase tracking-wide text-muted-foreground">
                Current Price
              </div>
              <div className="font-mono text-[11px]">
                SPY {primarySpot?.toFixed(2)}
                {spxSpot != null && (
                  <span className="text-muted-foreground"> · SPX {spxSpot.toFixed(2)}</span>
                )}
              </div>
            </div>
          </div>

          {analysis.transitions.length === 0 ? (
            <NoTransitionState
              baselineBias={baselineBias}
              lowest={analysis.lowest}
              highest={analysis.highest}
              rangeMax={rangeMax}
            />
          ) : (
            <ol className="space-y-1">
              {analysis.transitions
                .slice()
                .sort((a, b) => b.atPrice - a.atPrice)
                .map((t, i) => (
                  <li
                    key={`${t.direction}-${t.atPrice}-${i}`}
                    className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 space-y-1"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold">
                          {t.direction === "up" ? "Above" : "Below"} SPY {t.atPrice.toFixed(2)}
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                            ({t.direction === "up" ? "+" : "−"}
                            {t.distance.toFixed(2)} pts)
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${classTone(t.toClass)}`}
                          >
                            {classDot(t.toClass)} {shortLabel(t.toClass)}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            from {shortLabel(t.fromClass)} · score{" "}
                            {t.sample.result.insufficientReason ? "—" : t.sample.result.score}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                          t.confidence === "High"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : t.confidence === "Medium"
                              ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
                              : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        }`}
                      >
                        {t.confidence}
                      </span>
                    </div>
                    {t.reasons.length > 0 && (
                      <ul className="space-y-0.5 text-[10px] text-muted-foreground">
                        {t.reasons.map((r, ri) => (
                          <li key={ri} className="flex gap-1">
                            <span>•</span>
                            <span>{r}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
            </ol>
          )}

          {isDev && (
            <div className="pt-1 border-t border-border/40">
              <button
                type="button"
                onClick={() => setShowDebug((v) => !v)}
                className="text-[10px] text-muted-foreground hover:text-foreground underline"
              >
                {showDebug ? "Hide" : "Show"} debug table ({analysis.samples.length} samples · parity{" "}
                {analysis.parityOk ? "✓" : "⚠"})
              </button>
              {showDebug && (
              <div className="mt-1 max-h-56 overflow-auto rounded border border-border/60 bg-secondary/20">
                <table className="w-full text-[10px] font-mono">
                  <thead className="sticky top-0 bg-secondary/80 text-muted-foreground">
                    <tr>
                      <th className="px-1.5 py-0.5 text-left">Virt Spot</th>
                      <th className="px-1.5 py-0.5 text-right">Bull</th>
                      <th className="px-1.5 py-0.5 text-right">Bear</th>
                      <th className="px-1.5 py-0.5 text-right">Bull Ratio</th>
                      <th className="px-1.5 py-0.5 text-right">Cur Score</th>
                      <th className="px-1.5 py-0.5 text-right">Recalc</th>
                      <th className="px-1.5 py-0.5 text-left">Class</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.samples.map((s) => {
                      const isZero = Math.abs(s.delta) < 1e-6;
                      const curScore = baselineBias.insufficientReason
                        ? null
                        : baselineBias.score;
                      const recalc = s.result.insufficientReason ? null : s.result.score;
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
                          <td className="px-1.5 py-0.5 text-right text-muted-foreground">
                            {curScore ?? "—"}
                          </td>
                          <td className="px-1.5 py-0.5 text-right">{recalc ?? "—"}</td>
                          <td className="px-1.5 py-0.5">{shortLabel(s.result.classification)}</td>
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
            These are positioning bias transition levels — not support, resistance, targets, or
            predictions. Describes model stability as virtual spot changes; does not imply price
            will remain in the current classification.
          </p>
        </>
      )}
    </section>
  );
}

function NoTransitionState({
  baselineBias,
  lowest,
  highest,
  rangeMax,
}: {
  baselineBias: MarketBiasResult;
  lowest: Sample;
  highest: Sample;
  rangeMax: number;
}) {
  const cur = baselineBias.classification;
  const threshold = baselineBias.insufficientReason
    ? null
    : nextThresholdInfo(cur, baselineBias.score);

  return (
    <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 space-y-1 text-[11px]">
      <div className="font-semibold">
        No bias flip found within ±{rangeMax} points.
      </div>
      <ul className="space-y-0.5 font-mono text-[10px] text-muted-foreground">
        {!lowest.result.insufficientReason && (
          <li>
            Lowest modelled score: {lowest.result.score} at SPY {lowest.price.toFixed(2)} (
            {shortLabel(lowest.result.classification)})
          </li>
        )}
        {!highest.result.insufficientReason && (
          <li>
            Highest modelled score: {highest.result.score} at SPY {highest.price.toFixed(2)} (
            {shortLabel(highest.result.classification)})
          </li>
        )}
        {threshold && (
          <>
            <li>
              Next threshold: {shortLabel(threshold.label)}{" "}
              {threshold.direction === "down" ? "below" : "above"} score {threshold.boundary}
            </li>
            <li>
              Distance to threshold: {threshold.gap} pts from current score{" "}
              {baselineBias.score}
            </li>
          </>
        )}
      </ul>
      <p className="text-[10px] text-foreground">
        The model remains classified as {shortLabel(cur)} throughout the tested virtual-price range.
      </p>
      <p className="text-[9px] italic text-muted-foreground">
        This describes model stability across virtual spot — it does not imply price will remain in
        this classification.
      </p>
    </div>
  );
}
