/**
 * Confirmation Engine — pure scoring logic that turns external positioning
 * signals (futures, VIX, breadth, sympathy tickers) into a single
 * confirmation object that the Trade Command Center can consume.
 *
 * v1 only ships ES Futures. The shape is intentionally generic so adding
 * VIX / QQQ / NVDA / breadth is a matter of writing another
 * `compute<X>Confirmation` that returns the same `Confirmation` interface.
 */
import type { FuturesQuote } from "@/lib/futures.functions";

export type ConfirmationState = "Bullish" | "Bearish" | "Neutral" | "Unknown";

export type LevelDistance = {
  label: string;
  level: number | null;
  distance: number | null; // signed: ES - level
};

export type Confirmation = {
  source: string;             // "ES Futures", future: "VIX", "QQQ"...
  available: boolean;
  state: ConfirmationState;
  /** -10..+10. Positive = bullish confirmation, negative = bearish. */
  score: number;
  reasons: string[];
  /** Suggested adjustments — applied by TCC after base scores compute. */
  confidenceImpact: number;   // -10..+10 added to confidence
  tradeQualityImpact: number; // -10..+10 added to trade quality
  /** -1 = downgrade, 0 = no change, +1 = upgrade by one grade letter. */
  gradeShift: -1 | 0 | 1;
  /** "Reinforced" = futures aligns with bias; "Downgraded" = contradicts. */
  biasImpact: "Reinforced" | "Downgraded" | "Neutral";
  reasonSummary: string;
  // Source-specific data (futures-only for v1):
  symbol: string | null;
  price: number | null;
  previousClose: number | null;
  overnightPct: number | null;
  overnightPoints: number | null;
  distances: LevelDistance[];
  lastUpdate: string | null;
  /** Age of underlying data in seconds (null if unknown). */
  ageSeconds: number | null;
  /** Plain-text reliability tier based on data age. */
  reliability: "High" | "Medium" | "Low" | "Unknown";
  errorReason: string | null;
};

function reliabilityFor(ageSec: number | null): Confirmation["reliability"] {
  if (ageSec == null) return "Unknown";
  if (ageSec <= 120) return "High";
  if (ageSec <= 600) return "Medium";
  return "Low";
}

function unavailable(error?: string | null): Confirmation {
  return {
    source: "ES Futures",
    available: false,
    state: "Unknown",
    score: 0,
    reasons: ["Futures data unavailable"],
    confidenceImpact: 0,
    tradeQualityImpact: 0,
    gradeShift: 0,
    biasImpact: "Neutral",
    reasonSummary: "Futures data unavailable — TCC operating without futures confirmation.",
    symbol: null,
    price: null,
    previousClose: null,
    overnightPct: null,
    overnightPoints: null,
    distances: [],
    lastUpdate: null,
    ageSeconds: null,
    reliability: "Unknown",
    errorReason: error ?? null,
  };
}

export function computeFuturesConfirmation(args: {
  quote: FuturesQuote | null | undefined;
  error?: string | null;
  spxPutWall: number | null;
  spxCallWall: number | null;
  spxGammaWall: number | null;
  spxActiveMagnet: number | null;
  spyBias: "Bullish" | "Bearish" | "Neutral";
}): Confirmation {
  if (!args.quote) return unavailable(args.error);
  const es = args.quote;
  const pct = es.overnightPct;
  const dist = (lvl: number | null) =>
    lvl != null && isFinite(lvl) ? +(es.price - lvl).toFixed(2) : null;
  const distances: LevelDistance[] = [
    { label: "SPX Put Wall", level: args.spxPutWall, distance: dist(args.spxPutWall) },
    { label: "SPX Call Wall", level: args.spxCallWall, distance: dist(args.spxCallWall) },
    { label: "SPX Gamma Wall", level: args.spxGammaWall, distance: dist(args.spxGammaWall) },
    { label: "Active Magnet", level: args.spxActiveMagnet, distance: dist(args.spxActiveMagnet) },
  ];

  // ---- Score (-10..+10) ----------------------------------------------------
  let score = 0;
  const reasons: string[] = [];

  if (pct > 0.5) { score += 4; reasons.push(`Overnight gain ${pct.toFixed(2)}%`); }
  else if (pct > 0.15) { score += 2; reasons.push(`Modest overnight gain ${pct.toFixed(2)}%`); }
  else if (pct < -0.5) { score -= 4; reasons.push(`Overnight decline ${pct.toFixed(2)}%`); }
  else if (pct < -0.15) { score -= 2; reasons.push(`Modest overnight decline ${pct.toFixed(2)}%`); }
  else { reasons.push(`Flat overnight (${pct.toFixed(2)}%)`); }

  if (args.spxGammaWall != null) {
    if (es.price > args.spxGammaWall) { score += 2; reasons.push("ES above SPX Gamma Wall"); }
    else if (es.price < args.spxGammaWall) { score -= 2; reasons.push("ES below SPX Gamma Wall"); }
  }
  if (args.spxPutWall != null) {
    if (es.price > args.spxPutWall) { score += 1; reasons.push("ES above SPX Put Wall (support holding)"); }
    else { score -= 2; reasons.push("ES below SPX Put Wall (support broken)"); }
  }
  if (args.spxCallWall != null) {
    if (es.price > args.spxCallWall) { score += 2; reasons.push("ES above SPX Call Wall (resistance broken)"); }
    else if (Math.abs(es.price - args.spxCallWall) / args.spxCallWall < 0.001) {
      reasons.push("ES testing SPX Call Wall");
    }
  }

  score = Math.max(-10, Math.min(10, score));

  const state: ConfirmationState =
    score >= 3 ? "Bullish" : score <= -3 ? "Bearish" : "Neutral";

  // ---- Impacts -------------------------------------------------------------
  // Confidence: ~80% of score, Trade Quality: ~50%.
  const confidenceImpact = Math.round(score * 0.8);
  const tradeQualityImpact = Math.round(score * 0.5);

  const strongBull = score >= 6;
  const strongBear = score <= -6;

  let gradeShift: -1 | 0 | 1 = 0;
  let biasImpact: Confirmation["biasImpact"] = "Neutral";

  if (args.spyBias === "Bullish") {
    if (strongBull) { gradeShift = 1; biasImpact = "Reinforced"; }
    else if (strongBear) { gradeShift = -1; biasImpact = "Downgraded"; }
  } else if (args.spyBias === "Bearish") {
    if (strongBear) { gradeShift = 1; biasImpact = "Reinforced"; }
    else if (strongBull) { gradeShift = -1; biasImpact = "Downgraded"; }
  } else if (strongBull || strongBear) {
    biasImpact = "Reinforced";
  }

  const reasonSummary =
    `${state} (${score >= 0 ? "+" : ""}${score}) — ${reasons.slice(0, 2).join("; ")}`;

  return {
    source: "ES Futures",
    available: true,
    state,
    score,
    reasons,
    confidenceImpact,
    tradeQualityImpact,
    gradeShift,
    biasImpact,
    reasonSummary,
    symbol: es.symbol,
    price: es.price,
    previousClose: es.previousClose,
    overnightPct: es.overnightPct,
    overnightPoints: es.overnightPoints,
    distances,
    lastUpdate: es.ts,
    ageSeconds: (() => {
      const t = Date.parse(es.ts);
      return isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 1000)) : null;
    })(),
    reliability: reliabilityFor(
      (() => {
        const t = Date.parse(es.ts);
        return isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 1000)) : null;
      })(),
    ),
    errorReason: null,
  };
}

const GRADE_ORDER = ["D", "C", "B", "A"] as const;
export function shiftGrade(g: "A" | "B" | "C" | "D", shift: -1 | 0 | 1): "A" | "B" | "C" | "D" {
  const idx = GRADE_ORDER.indexOf(g);
  if (idx < 0) return g;
  const next = Math.max(0, Math.min(GRADE_ORDER.length - 1, idx + shift));
  return GRADE_ORDER[next];
}

/**
 * Apply a Confirmation to a bias label. Strong contradictions can downgrade
 * a directional bias to Neutral; strong reinforcement leaves bias intact.
 */
export function adjustBias(
  bias: "Bullish" | "Bearish" | "Neutral",
  conf: Confirmation,
): "Bullish" | "Bearish" | "Neutral" {
  if (!conf.available) return bias;
  if (bias === "Bullish" && conf.score <= -6) return "Neutral";
  if (bias === "Bearish" && conf.score >= 6) return "Neutral";
  if (bias === "Neutral" && conf.score >= 6) return "Bullish";
  if (bias === "Neutral" && conf.score <= -6) return "Bearish";
  return bias;
}
