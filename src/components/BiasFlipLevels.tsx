// Bias Flip Levels — virtually shifts spot through nearby prices and reruns
// the existing Positioning Bias engine to detect classification transitions.
// This is NOT support/resistance/target/prediction — only a transparency tool
// showing where the current bias model would classify the market differently.

import { useMemo, useState } from "react";
import {
  computeMarketBias,
  type BiasClassification,
  type MarketBiasResult,
} from "@/lib/market-bias";
import type { PositioningChange } from "@/lib/positioning-diff";

type Props = {
  allChanges: PositioningChange[];
  spySpot: number | null;
  spxSpot: number | null;
  hasSpot: boolean;
  isStale: boolean;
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

function classDot(c: BiasClassification): string {
  if (c === "Bullish" || c === "Slightly Bullish") return "🟢";
  if (c === "Bearish" || c === "Slightly Bearish") return "🔴";
  return "🟡";
}

function shortLabel(c: BiasClassification): string {
  if (c === "Neutral / No Clear Bias") return "Neutral";
  return c;
}

/** Rebuild changes with distanceFromSpot recomputed for a virtual SPY spot. */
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
    if (bullDelta < 0) out.push(`Weighted bullish flow drops ${Math.abs(bullDelta).toFixed(1)} as spot ${direction === "up" ? "rises" : "falls"}.`);
    if (bearDelta > 0) out.push(`Weighted bearish flow rises ${bearDelta.toFixed(1)} at nearby strikes.`);
  } else if (nextIdx > prevIdx) {
    if (bullDelta > 0) out.push(`Weighted bullish flow rises ${bullDelta.toFixed(1)} as spot ${direction === "up" ? "rises" : "falls"}.`);
    if (bearDelta < 0) out.push(`Weighted bearish flow drops ${Math.abs(bearDelta).toFixed(1)} at nearby strikes.`);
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

export function BiasFlipLevels({ allChanges, spySpot, spxSpot, hasSpot, isStale }: Props) {
  const primarySpot = spySpot;
  const rangeMax = 10; // SPY points
  const step = 0.25;
  const [showDebug, setShowDebug] = useState(false);

  const analysis = useMemo(() => {
    if (!hasSpot || primarySpot == null || allChanges.length === 0) return null;

    const samples: Sample[] = [];
    for (let d = -rangeMax; d <= rangeMax + 1e-9; d += step) {
      const delta = +d.toFixed(2);
      const price = +(primarySpot + delta).toFixed(2);
      const virt = virtualize(allChanges, primarySpot, spxSpot, delta);
      const result = computeMarketBias({ changes: virt, hasSpot: true, isStale });
      samples.push({ price, delta, result });
    }

    // Baseline = delta 0 sample (index at rangeMax / step)
    const zeroIdx = samples.findIndex((s) => Math.abs(s.delta) < 1e-6);
    const baseline = samples[zeroIdx] ?? samples[Math.floor(samples.length / 2)];

    const transitions: Transition[] = [];

    // Walk upward.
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

    // Walk downward.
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

    return { baseline, transitions, samples };
  }, [allChanges, primarySpot, spxSpot, hasSpot, isStale]);

  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-2">
      <div>
        <h3 className="text-sm font-semibold leading-tight">Bias Flip Levels</h3>
        <p className="text-[10px] text-muted-foreground">
          Price levels where the current positioning model would change classification.
        </p>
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
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded border border-border bg-secondary/30 px-2 py-1">
              <div className="text-[9px] uppercase tracking-wide text-muted-foreground">Current Bias</div>
              <div className="flex items-center gap-1.5">
                <span
                  className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${classTone(analysis.baseline.result.classification)}`}
                >
                  {classDot(analysis.baseline.result.classification)} {shortLabel(analysis.baseline.result.classification)}
                </span>
                <span className="font-mono text-[11px]">
                  {analysis.baseline.result.insufficientReason ? "—" : analysis.baseline.result.score}
                  <span className="text-muted-foreground">/100</span>
                </span>
              </div>
            </div>
            <div className="rounded border border-border bg-secondary/30 px-2 py-1">
              <div className="text-[9px] uppercase tracking-wide text-muted-foreground">Current Price</div>
              <div className="font-mono text-[11px]">
                SPY {primarySpot?.toFixed(2)}
                {spxSpot != null && (
                  <span className="text-muted-foreground"> · SPX {spxSpot.toFixed(2)}</span>
                )}
              </div>
            </div>
          </div>

          {analysis.transitions.length === 0 ? (
            <p className="text-[11px] text-muted-foreground italic">
              No classification changes within ±{rangeMax} SPY points. Positioning bias is stable across the searched range.
            </p>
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
                      <th className="px-1.5 py-0.5 text-right">Bull Ratio</th>
                      <th className="px-1.5 py-0.5 text-right">Cur Score</th>
                      <th className="px-1.5 py-0.5 text-right">Recalc</th>
                      <th className="px-1.5 py-0.5 text-left">Class</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.samples.map((s) => {
                      const isZero = Math.abs(s.delta) < 1e-6;
                      const curScore = analysis.baseline.result.insufficientReason
                        ? null
                        : analysis.baseline.result.score;
                      const recalc = s.result.insufficientReason ? null : s.result.score;
                      return (
                        <tr
                          key={s.delta}
                          className={isZero ? "bg-primary/10 font-semibold" : ""}
                        >
                          <td className="px-1.5 py-0.5">{s.price.toFixed(2)}</td>
                          <td className="px-1.5 py-0.5 text-right text-emerald-300">{s.result.bullTotal.toFixed(1)}</td>
                          <td className="px-1.5 py-0.5 text-right text-rose-300">{s.result.bearTotal.toFixed(1)}</td>
                          <td className="px-1.5 py-0.5 text-right">{s.result.bullRatio.toFixed(3)}</td>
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

          <p className="text-[9px] italic text-muted-foreground">
            These are positioning bias transition levels — not support, resistance, targets, or predictions.
          </p>
        </>
      )}
    </section>
  );
}
