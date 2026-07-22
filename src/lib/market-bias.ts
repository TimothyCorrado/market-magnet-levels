// Transparent market-bias engine. Consumes positioning changes (raw call/put
// OI deltas) and returns a 0-100 directional score plus a gamma regime label.
//
// Design rules:
//  - Directional bias is derived from OI deltas ONLY. Net GEX is never used
//    to infer direction — it feeds the separate "gamma regime" concept.
//  - Distance-weighted: strikes closer to spot matter more.
//  - Magnitude-weighted with a log cap so a single huge strike can't dominate.
//  - Expiration-weighted: nearest expiration matters most.

import type { PositioningChange } from "@/lib/positioning-diff";
import type { DealerImpact } from "@/lib/institutional-analysis";

export type BiasClassification =
  | "Bullish"
  | "Slightly Bullish"
  | "Neutral / No Clear Bias"
  | "Slightly Bearish"
  | "Bearish";

export type BiasConfidence = "High" | "Medium" | "Low" | "Insufficient Data";

export type BiasContributor = {
  symbol: string;
  strike: number;
  expiration: string;
  distance: number | null;
  reason: string;
  baseSignal: number;
  distanceWeight: number;
  magnitudeWeight: number;
  expirationWeight: number;
  weighted: number;
  side: "bull" | "bear";
};

export type MarketBiasResult = {
  classification: BiasClassification;
  score: number; // 0-100
  bullRatio: number; // Bull / (Bull + Bear), 0..1 (0.5 when balanced)
  confidence: BiasConfidence;
  agreementPct: number; // 0-1
  bullTotal: number;
  bearTotal: number;
  reasons: string[]; // 2-4 plain-English reasons
  contributors: BiasContributor[]; // sorted by |weighted| desc
  topBull: BiasContributor[]; // top 3
  topBear: BiasContributor[]; // top 3
  mostImportantStrike: BiasContributor | null;
  usableStrikeCount: number;
  insufficientReason: string | null;
};

export type GammaRegimeResult = {
  label: "Stabilizing" | "Mixed" | "Volatility-supportive";
  explanation: string;
};

/**
 * Continuous SPY distance weight — exponential decay so nearby strikes bite
 * gradually as spot moves. Half-life ≈ 2 SPY pts; floor 0.05 so far strikes
 * don't fully vanish. Continuous curve is required so that virtual spot
 * sweeps produce continuous score changes (a step curve pins strikes >7 pts
 * away at a flat weight across the whole sweep and the ratio never moves).
 */
function distanceWeightSPY(distSpyPts: number): number {
  const a = Math.abs(distSpyPts);
  const w = Math.exp(-a / 2.0);
  return Math.max(0.05, w);
}

function distanceWeightFor(symbol: string, distance: number): number {
  const spyEquiv = symbol.toUpperCase() === "SPX" ? distance / 10 : distance;
  return distanceWeightSPY(spyEquiv);
}

function magnitudeWeight(oiChange: number): number {
  const raw = Math.log10(Math.abs(oiChange) + 10) / 2;
  return Math.min(2, Math.max(0.5, raw));
}

/** Rank expirations per symbol (0=nearest, 1=next, ...) and return weight. */
function buildExpirationWeights(changes: PositioningChange[]): Map<string, number> {
  const bySymbol = new Map<string, Set<string>>();
  for (const c of changes) {
    if (!bySymbol.has(c.symbol)) bySymbol.set(c.symbol, new Set());
    bySymbol.get(c.symbol)!.add(c.expiration);
  }
  const key = (sym: string, exp: string) => `${sym}|${exp}`;
  const out = new Map<string, number>();
  for (const [sym, expSet] of bySymbol) {
    const sorted = [...expSet].sort();
    sorted.forEach((exp, i) => {
      const isMonthly = (() => {
        const [, , d] = exp.split("-").map(Number);
        return d >= 15 && d <= 21; // rough OPEX heuristic
      })();
      let w: number;
      if (i === 0) w = 1.0;
      else if (i === 1) w = 0.65;
      else if (isMonthly) w = 0.2;
      else w = 0.35;
      out.set(key(sym, exp), w);
    });
  }
  return out;
}

type Side = {
  base: number;
  reason: string;
  oiChange: number;
};

/** Derive per-row signals from raw call/put OI deltas. Each row can emit up to two signals (call side + put side). */
function signalsFor(c: PositioningChange): Side[] {
  const above = (c.distanceFromSpot ?? 0) >= 0;
  const out: Side[] = [];

  // Call-side signal
  if (Math.abs(c.deltaCallOI) >= 250) {
    if (c.deltaCallOI > 0 && above) {
      out.push({ base: +1, reason: "Call exposure added above spot", oiChange: c.deltaCallOI });
    } else if (c.deltaCallOI > 0 && !above) {
      out.push({ base: -1, reason: "Call exposure added below spot", oiChange: c.deltaCallOI });
    } else if (c.deltaCallOI < 0 && above) {
      out.push({ base: -1, reason: "Call exposure reduced above spot", oiChange: c.deltaCallOI });
    } else if (c.deltaCallOI < 0 && !above) {
      out.push({ base: +1, reason: "Call exposure reduced below spot", oiChange: c.deltaCallOI });
    }
  }

  // Put-side signal
  if (Math.abs(c.deltaPutOI) >= 250) {
    if (c.deltaPutOI < 0 && !above) {
      out.push({ base: +2, reason: "Put hedge removal below/near spot", oiChange: c.deltaPutOI });
    } else if (c.deltaPutOI > 0 && above) {
      out.push({ base: +1, reason: "Put exposure added above spot", oiChange: c.deltaPutOI });
    } else if (c.deltaPutOI > 0 && !above) {
      out.push({ base: -2, reason: "Put exposure added below spot", oiChange: c.deltaPutOI });
    }
    // Put removal above spot → not clearly directional; skip.
  }

  return out;
}

export type BiasInputs = {
  changes: PositioningChange[];
  hasSpot: boolean;
  isStale: boolean;
};

// ============================================================================
// Shared scoping helpers — both the Positioning Bias card and Bias Flip Levels
// MUST route through these so their inputs are byte-identical at the live spot.
// ============================================================================

export type ExpScope = "intraday" | "weekly" | "monthly";

export function classifyExp(exp: string): ExpScope {
  const [y, m, d] = exp.split("-").map(Number);
  if (!y || !m || !d) return "weekly";
  const expDate = new Date(Date.UTC(y, m - 1, d));
  const now = new Date();
  const dte = Math.round(
    (expDate.getTime() -
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) /
      86_400_000,
  );
  if (dte <= 1) return "intraday";
  if (d >= 15 && d <= 21 && expDate.getUTCDay() === 5) return "monthly";
  return "weekly";
}

/** Filter positioning changes for a given expiration scope. */
export function scopeChanges(
  allChanges: PositioningChange[],
  scope: ExpScope,
): PositioningChange[] {
  if (scope === "intraday") {
    const bySym = new Map<string, string>();
    for (const c of allChanges) {
      const cur = bySym.get(c.symbol);
      if (!cur || c.expiration < cur) bySym.set(c.symbol, c.expiration);
    }
    return allChanges.filter((c) => bySym.get(c.symbol) === c.expiration);
  }
  return allChanges.filter((c) => classifyExp(c.expiration) === scope);
}

export function computeMarketBias({ changes, hasSpot, isStale }: BiasInputs): MarketBiasResult {
  const expWeights = buildExpirationWeights(changes);
  const contributors: BiasContributor[] = [];

  // "Usable nearby strikes" = SPY within 7pts OR SPX within 70pts, per row that has distance.
  const usableNearby = new Set<string>();
  for (const c of changes) {
    if (c.distanceFromSpot == null) continue;
    const spyEquiv = c.symbol.toUpperCase() === "SPX" ? c.distanceFromSpot / 10 : c.distanceFromSpot;
    if (Math.abs(spyEquiv) <= 7) usableNearby.add(`${c.symbol}|${c.strike}|${c.expiration}`);
  }

  for (const c of changes) {
    if (c.distanceFromSpot == null) continue;
    const dw = distanceWeightFor(c.symbol, c.distanceFromSpot);
    const ew = expWeights.get(`${c.symbol}|${c.expiration}`) ?? 0.35;
    for (const s of signalsFor(c)) {
      const mw = magnitudeWeight(s.oiChange);
      const weighted = s.base * dw * mw * ew;
      if (weighted === 0) continue;
      contributors.push({
        symbol: c.symbol,
        strike: c.strike,
        expiration: c.expiration,
        distance: c.distanceFromSpot,
        reason: s.reason,
        baseSignal: s.base,
        distanceWeight: +dw.toFixed(3),
        magnitudeWeight: +mw.toFixed(3),
        expirationWeight: ew,
        weighted: +weighted.toFixed(3),
        side: weighted > 0 ? "bull" : "bear",
      });
    }
  }

  contributors.sort((a, b) => Math.abs(b.weighted) - Math.abs(a.weighted));

  const bullTotal = contributors.filter((x) => x.weighted > 0).reduce((a, b) => a + b.weighted, 0);
  const bearTotal = contributors.filter((x) => x.weighted < 0).reduce((a, b) => a + Math.abs(b.weighted), 0);
  const total = bullTotal + bearTotal;
  const agreementPct = total > 0 ? Math.max(bullTotal, bearTotal) / total : 0;

  // Insufficient data guardrails
  let insufficientReason: string | null = null;
  if (isStale) insufficientReason = "Data appears stale";
  else if (!hasSpot) insufficientReason = "Spot price unavailable";
  else if (usableNearby.size < 5) insufficientReason = `Only ${usableNearby.size} usable nearby strikes`;
  else if (changes.length === 0) insufficientReason = "No positioning changes";

  // Score derived directly from Bull Ratio = Bull / (Bull + Bear).
  // Ratio 0.5 → score 50 (balanced); 1.0 → 100 (all bull); 0.0 → 0 (all bear).
  const bullRatio = total > 0 ? bullTotal / total : 0.5;
  let score = 50;
  if (total > 0) {
    score = Math.max(0, Math.min(100, Math.round(100 * bullRatio)));
  }

  // Neutral collapse when sides are close (< ~10% edge from parity)
  const edge = total > 0 ? Math.abs(bullTotal - bearTotal) / total : 0;
  let classification: BiasClassification;
  if (insufficientReason) classification = "Neutral / No Clear Bias";
  else if (edge < 0.1) classification = "Neutral / No Clear Bias";
  else if (score >= 65) classification = "Bullish";
  else if (score >= 55) classification = "Slightly Bullish";
  else if (score >= 45) classification = "Neutral / No Clear Bias";
  else if (score >= 35) classification = "Slightly Bearish";
  else classification = "Bearish";

  let confidence: BiasConfidence;
  if (insufficientReason) confidence = "Insufficient Data";
  else if (agreementPct >= 0.7) confidence = "High";
  else if (agreementPct >= 0.55) confidence = "Medium";
  else confidence = "Low";

  const topBull = contributors.filter((c) => c.side === "bull").slice(0, 3);
  const topBear = contributors.filter((c) => c.side === "bear").slice(0, 3);

  const reasons: string[] = [];
  if (insufficientReason) {
    reasons.push(`Positioning bias suppressed: ${insufficientReason.toLowerCase()}.`);
  } else {
    if (topBull[0]) {
      reasons.push(
        `${topBull[0].reason} at ${topBull[0].symbol} ${topBull[0].strike} supports the upside case.`,
      );
    }
    if (topBear[0]) {
      reasons.push(
        `${topBear[0].reason} at ${topBear[0].symbol} ${topBear[0].strike} works against the upside case.`,
      );
    }
    if (edge < 0.1) {
      reasons.push("Bullish and bearish flows are near parity — positioning bias suggests no clear direction.");
    } else if (classification === "Bullish" || classification === "Slightly Bullish") {
      reasons.push(
        `Weighted flow leans bullish (${bullTotal.toFixed(1)} vs ${bearTotal.toFixed(1)}); positioning bias suggests upside pressure.`,
      );
    } else if (classification === "Bearish" || classification === "Slightly Bearish") {
      reasons.push(
        `Weighted flow leans bearish (${bearTotal.toFixed(1)} vs ${bullTotal.toFixed(1)}); positioning bias suggests downside pressure.`,
      );
    }
    if (agreementPct < 0.55) {
      reasons.push("Signal agreement is low; treat the read as tentative.");
    }
  }

  return {
    classification,
    score,
    bullRatio: +bullRatio.toFixed(4),
    confidence,
    agreementPct,
    bullTotal: +bullTotal.toFixed(2),
    bearTotal: +bearTotal.toFixed(2),
    reasons: reasons.slice(0, 4),
    contributors,
    topBull,
    topBear,
    mostImportantStrike: contributors[0] ?? null,
    usableStrikeCount: usableNearby.size,
    insufficientReason,
  };
}

/** Gamma regime — derived from Net GEX tilt. Never expressed as directional. */
export function describeGammaRegime(dealer: DealerImpact): GammaRegimeResult {
  if (dealer.label === "Stabilizing") {
    return {
      label: "Stabilizing",
      explanation:
        "Nearby gamma is net positive. Dealer hedging tends to lean against price moves, which typically suppresses intraday volatility. This is a volatility read, not a directional one.",
    };
  }
  if (dealer.label === "Volatility-supportive") {
    return {
      label: "Volatility-supportive",
      explanation:
        "Nearby gamma is net negative. Dealer hedging tends to lean with price moves, which can amplify swings. This is a volatility read, not a directional one.",
    };
  }
  return {
    label: "Mixed",
    explanation:
      "Nearby gamma is not clearly positive or negative. Expect neither strong suppression nor strong amplification of moves from dealer hedging alone.",
  };
}
