// Level Engine — canonical, independently calculated institutional levels.
//
// ONE canonical pipeline feeds every consumer:
//
//   RAW OPTION CONTRACTS (chain rows, already deduplicated by strike when the
//   chain is built in options.functions.ts / cboe.functions.ts)
//     ↓ filter instrument (SPX rows and SPY rows never mix — separate chains)
//     ↓ filter expirations (the loaded expiration(s) of that chain)
//     ↓ signed contract GEX:  callGEX = +γc·OIc·100·S   putGEX = −γp·OIp·100·S
//        (multiplier 100 applied exactly once, inside computeGEX)
//     ↓ aggregate by strike
//   CANONICAL STRIKE-LEVEL GEX TABLE  → GexRow[] from computeGEX()
//
// Every level below is scored from that one table. No level is copied from
// another level: Call Wall uses call-side data only, Put Wall uses put-side
// data only, Magnet has its own composite, Gamma Wall uses net GEX, and
// Gamma Flip is a true aggregate-gamma zero crossing (not a strike ranking).

import type { GexRow } from "@/lib/gex-engine";
import { bsGamma } from "@/lib/gex-engine";
import type { StrikeRow } from "@/lib/options.functions";

export type LevelKind = "callWall" | "putWall" | "magnet" | "gammaWall";

export type CandidateRow = {
  strike: number;
  callOI: number;
  putOI: number;
  callGEX: number;
  putGEX: number;
  netGEX: number;
  distance: number;      // strike - spot
  distancePct: number;   // (strike - spot) / spot
  callWallScore: number | null; // null = not a qualifying candidate for that level
  putWallScore: number | null;
  magnetScore: number | null;
};

export type LevelPick = {
  kind: LevelKind;
  strike: number | null;
  score: number | null;
  /** Confidence 0-100 derived from the winner's margin over the runner-up. */
  confidence: number | null;
  confidenceLabel: "High" | "Moderate" | "Low" | "Insufficient data";
  netGEX: number | null;
  callOI: number;
  putOI: number;
  callGEX: number;
  putGEX: number;
  reason: string;
  formula: string;
};

export type GammaFlipResult = {
  strike: number | null;
  belowGamma: number | null; // aggregate gamma just below the crossing
  aboveGamma: number | null; // aggregate gamma just above the crossing
  method: "Aggregate gamma zero-crossing interpolation";
  curve: { price: number; totalGamma: number }[];
  note: string | null;
  confidenceLabel: "High" | "Low" | "None";
};

export type LevelSet = {
  spot: number;
  scopeLabel: string;
  windowPct: number | null;
  expirations: string[];
  rowsInScope: number;
  rowsTotal: number;
  minStrike: number | null;
  maxStrike: number | null;
  candidates: CandidateRow[];
  callWall: LevelPick;
  putWall: LevelPick;
  magnet: LevelPick;
  gammaWall: LevelPick;
};

/** Documented scoring weights — surfaced in the UI audit section. */
export const FORMULAS = {
  callWall:
    "Call Wall Score = 0.55·normalized(Call OI) + 0.30·normalized(Call GEX) + 0.15·proximity(σ=1.5%). Candidates: strikes at or above spot. Put-side data is not used.",
  putWall:
    "Put Wall Score = 0.55·normalized(Put OI) + 0.30·normalized(|Put GEX|) + 0.15·proximity(σ=1.5%). Candidates: strikes at or below spot. Call-side data is not used.",
  magnet:
    "Magnet Score = 0.35·normalized(Call OI + Put OI) + 0.25·normalized(positive Net GEX) + 0.25·proximity(σ=0.75%, strongly penalizes distance) + 0.15·normalized(neighbour OI cluster ±2 strikes). Candidates: every strike in scope, above and below spot.",
  gammaWall:
    "Gamma Wall = strike with the largest absolute Net GEX in scope, taken from the canonical strike-level GEX table. Its actual signed Net GEX is displayed.",
  gammaFlip:
    "Gamma Flip = zero crossing of aggregate dealer gamma TotalGamma(S) = Σ (γcall(S,K)·OIcall − γput(S,K)·OIput)·100·S, re-evaluated with Black-Scholes at each hypothetical underlying price S across ±8% of spot, then linearly interpolated between the two prices that bracket zero.",
} as const;

const norm = (v: number, max: number) => (max > 0 ? Math.max(0, v) / max : 0);
const proximity = (strike: number, spot: number, sigmaPct: number) => {
  const d = Math.abs(strike - spot) / spot / sigmaPct;
  return Math.exp(-d * d);
};

function confidenceFrom(best: number, runnerUp: number): { value: number; label: LevelPick["confidenceLabel"] } {
  if (!(best > 0)) return { value: 0, label: "Insufficient data" };
  const margin = (best - Math.max(0, runnerUp)) / best; // 0..1
  const value = Math.round(Math.min(100, 40 + margin * 120));
  return { value, label: value >= 70 ? "High" : value >= 50 ? "Moderate" : "Low" };
}

function emptyPick(kind: LevelKind, formula: string): LevelPick {
  return {
    kind,
    strike: null,
    score: null,
    confidence: null,
    confidenceLabel: "Insufficient data",
    netGEX: null,
    callOI: 0,
    putOI: 0,
    callGEX: 0,
    putGEX: 0,
    reason: "Insufficient data — no qualifying strikes in scope.",
    formula,
  };
}

function pickFrom(
  kind: LevelKind,
  scored: { row: CandidateRow; score: number }[],
  formula: string,
  reason: (r: CandidateRow, score: number) => string,
): LevelPick {
  const ranked = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) return emptyPick(kind, formula);
  const top = ranked[0];
  const conf = confidenceFrom(top.score, ranked[1]?.score ?? 0);
  return {
    kind,
    strike: top.row.strike,
    score: +top.score.toFixed(4),
    confidence: conf.value,
    confidenceLabel: conf.label,
    netGEX: top.row.netGEX,
    callOI: top.row.callOI,
    putOI: top.row.putOI,
    callGEX: top.row.callGEX,
    putGEX: top.row.putGEX,
    reason: reason(top.row, top.score),
    formula,
  };
}

/**
 * Build the independently scored level set from the canonical GEX table.
 * `windowPct` restricts candidates to |strike − spot| ≤ spot·windowPct
 * (Active mode). Pass null for the full chain (Structural mode).
 */
export function computeLevelSet(args: {
  rows: GexRow[];
  spot: number;
  windowPct: number | null;
  expirations: string[];
}): LevelSet {
  const { rows, spot, windowPct, expirations } = args;
  const inScope =
    windowPct == null ? rows : rows.filter((r) => Math.abs(r.strike - spot) <= spot * windowPct);
  const strikes = inScope.map((r) => r.strike);

  const base: LevelSet = {
    spot,
    scopeLabel:
      windowPct == null ? "Structural — full loaded chain" : `Active — ±${(windowPct * 100).toFixed(0)}% of spot`,
    windowPct,
    expirations,
    rowsInScope: inScope.length,
    rowsTotal: rows.length,
    minStrike: strikes.length ? Math.min(...strikes) : null,
    maxStrike: strikes.length ? Math.max(...strikes) : null,
    candidates: [],
    callWall: emptyPick("callWall", FORMULAS.callWall),
    putWall: emptyPick("putWall", FORMULAS.putWall),
    magnet: emptyPick("magnet", FORMULAS.magnet),
    gammaWall: emptyPick("gammaWall", FORMULAS.gammaWall),
  };
  if (!inScope.length) return base;

  // ── Normalizers, computed per side so the sides never contaminate each other.
  const maxCallOI = Math.max(...inScope.map((r) => r.callOI));
  const maxPutOI = Math.max(...inScope.map((r) => r.putOI));
  const maxCallGEX = Math.max(...inScope.map((r) => Math.max(0, r.callGEX)));
  const maxPutGEX = Math.max(...inScope.map((r) => Math.abs(Math.min(0, r.putGEX))));
  const maxTotalOI = Math.max(...inScope.map((r) => r.callOI + r.putOI));
  const maxPosNet = Math.max(...inScope.map((r) => Math.max(0, r.netGEX)));

  // Neighbour OI cluster (±2 strikes by index in the sorted scope).
  const sorted = [...inScope].sort((a, b) => a.strike - b.strike);
  const idx = new Map(sorted.map((r, i) => [r.strike, i]));
  const clusterOI = (r: GexRow) => {
    const i = idx.get(r.strike) ?? 0;
    let sum = 0;
    for (let j = i - 2; j <= i + 2; j++) {
      const n = sorted[j];
      if (n) sum += n.callOI + n.putOI;
    }
    return sum;
  };
  const maxCluster = Math.max(...sorted.map(clusterOI));

  const candidates: CandidateRow[] = sorted.map((r) => {
    const isAbove = r.strike >= spot;
    const isBelow = r.strike <= spot;

    // CALL WALL — call-side inputs only.
    const callWallScore = isAbove && r.callOI > 0
      ? 0.55 * norm(r.callOI, maxCallOI) +
        0.30 * norm(r.callGEX, maxCallGEX) +
        0.15 * proximity(r.strike, spot, 0.015)
      : null;

    // PUT WALL — put-side inputs only.
    const putWallScore = isBelow && r.putOI > 0
      ? 0.55 * norm(r.putOI, maxPutOI) +
        0.30 * norm(Math.abs(Math.min(0, r.putGEX)), maxPutGEX) +
        0.15 * proximity(r.strike, spot, 0.015)
      : null;

    // MAGNET — independent composite; heavily distance-penalized.
    const totalOI = r.callOI + r.putOI;
    const magnetScore = totalOI > 0
      ? 0.35 * norm(totalOI, maxTotalOI) +
        0.25 * norm(Math.max(0, r.netGEX), maxPosNet) +
        0.25 * proximity(r.strike, spot, 0.0075) +
        0.15 * norm(clusterOI(r), maxCluster)
      : null;

    return {
      strike: r.strike,
      callOI: r.callOI,
      putOI: r.putOI,
      callGEX: r.callGEX,
      putGEX: r.putGEX,
      netGEX: r.netGEX,
      distance: +(r.strike - spot).toFixed(2),
      distancePct: (r.strike - spot) / spot,
      callWallScore: callWallScore == null ? null : +callWallScore.toFixed(4),
      putWallScore: putWallScore == null ? null : +putWallScore.toFixed(4),
      magnetScore: magnetScore == null ? null : +magnetScore.toFixed(4),
    };
  });

  const callWall = pickFrom(
    "callWall",
    candidates.filter((c) => c.callWallScore != null).map((c) => ({ row: c, score: c.callWallScore! })),
    FORMULAS.callWall,
    (r, s) =>
      `Highest call-side score (${s.toFixed(3)}) among strikes at or above spot: ${r.callOI.toLocaleString()} call OI and ${r.callGEX >= 0 ? "+" : ""}${Math.round(r.callGEX).toLocaleString()} call GEX, ${Math.abs(r.distancePct * 100).toFixed(2)}% above spot. Put-side data was excluded from this calculation.`,
  );

  const putWall = pickFrom(
    "putWall",
    candidates.filter((c) => c.putWallScore != null).map((c) => ({ row: c, score: c.putWallScore! })),
    FORMULAS.putWall,
    (r, s) =>
      `Highest put-side score (${s.toFixed(3)}) among strikes at or below spot: ${r.putOI.toLocaleString()} put OI and ${Math.round(r.putGEX).toLocaleString()} put GEX, ${Math.abs(r.distancePct * 100).toFixed(2)}% below spot. Call-side data was excluded from this calculation.`,
  );

  const magnet = pickFrom(
    "magnet",
    candidates.filter((c) => c.magnetScore != null).map((c) => ({ row: c, score: c.magnetScore! })),
    FORMULAS.magnet,
    (r, s) =>
      `Independent magnet composite scored highest here (${s.toFixed(3)}): ${(r.callOI + r.putOI).toLocaleString()} combined OI, net GEX ${r.netGEX >= 0 ? "+" : ""}${Math.round(r.netGEX).toLocaleString()}, only ${Math.abs(r.distance).toFixed(2)} from spot with supporting open interest at neighbouring strikes.`,
  );

  const gammaWallRow = candidates.reduce<CandidateRow | null>(
    (b, c) => (b == null || Math.abs(c.netGEX) > Math.abs(b.netGEX) ? c : b),
    null,
  );
  const gammaWall: LevelPick = gammaWallRow && Math.abs(gammaWallRow.netGEX) > 0
    ? {
        kind: "gammaWall",
        strike: gammaWallRow.strike,
        score: +Math.abs(gammaWallRow.netGEX).toFixed(2),
        confidence: (() => {
          const second = candidates
            .filter((c) => c.strike !== gammaWallRow.strike)
            .reduce((m, c) => Math.max(m, Math.abs(c.netGEX)), 0);
          return confidenceFrom(Math.abs(gammaWallRow.netGEX), second).value;
        })(),
        confidenceLabel: (() => {
          const second = candidates
            .filter((c) => c.strike !== gammaWallRow.strike)
            .reduce((m, c) => Math.max(m, Math.abs(c.netGEX)), 0);
          return confidenceFrom(Math.abs(gammaWallRow.netGEX), second).label;
        })(),
        netGEX: gammaWallRow.netGEX,
        callOI: gammaWallRow.callOI,
        putOI: gammaWallRow.putOI,
        callGEX: gammaWallRow.callGEX,
        putGEX: gammaWallRow.putGEX,
        reason: `Largest absolute net gamma exposure in scope: net GEX ${gammaWallRow.netGEX >= 0 ? "+" : ""}${Math.round(gammaWallRow.netGEX).toLocaleString()} at ${gammaWallRow.strike}, taken from the same canonical strike-level GEX table used by the positioning summary.`,
        formula: FORMULAS.gammaWall,
      }
    : emptyPick("gammaWall", FORMULAS.gammaWall);

  return { ...base, candidates, callWall, putWall, magnet, gammaWall };
}

/**
 * True aggregate dealer-gamma zero crossing.
 *
 * For each hypothetical underlying price S we re-evaluate Black-Scholes gamma
 * for EVERY strike (calls positive, puts negative), multiply by open interest
 * and the 100 multiplier exactly once, and sum. The sign change of that curve
 * is the gamma flip; the exact level is linearly interpolated between the two
 * bracketing prices. If the curve never changes sign inside the scanned range
 * we return null rather than extrapolating.
 */
export function computeGammaFlipCurve(args: {
  strikes: StrikeRow[];
  spot: number;
  expirationIso: string;
  rangePct?: number;
  steps?: number;
}): GammaFlipResult {
  const { strikes, spot, expirationIso, rangePct = 0.08, steps = 160 } = args;
  const empty: GammaFlipResult = {
    strike: null,
    belowGamma: null,
    aboveGamma: null,
    method: "Aggregate gamma zero-crossing interpolation",
    curve: [],
    note: "Insufficient data — no implied volatilities available to rebuild the gamma curve.",
    confidenceLabel: "None",
  };
  if (!spot || !strikes.length) return empty;

  const ms = new Date(expirationIso + "T16:00:00-04:00").getTime() - Date.now();
  const T = Math.max(ms / (365 * 24 * 3600 * 1000), 1 / 365 / 8);

  const usable = strikes.filter((s) => (s.callIV > 0 && s.callOI > 0) || (s.putIV > 0 && s.putOI > 0));
  if (!usable.length) return empty;

  const lo = spot * (1 - rangePct);
  const hi = spot * (1 + rangePct);
  const curve: { price: number; totalGamma: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const S = lo + ((hi - lo) * i) / steps;
    let total = 0;
    for (const s of usable) {
      if (s.callOI > 0 && s.callIV > 0) total += bsGamma(S, s.strike, T, s.callIV) * s.callOI * 100 * S;
      if (s.putOI > 0 && s.putIV > 0) total -= bsGamma(S, s.strike, T, s.putIV) * s.putOI * 100 * S;
    }
    curve.push({ price: +S.toFixed(2), totalGamma: total });
  }

  const crossings: { price: number; below: number; above: number }[] = [];
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if ((a.totalGamma < 0 && b.totalGamma > 0) || (a.totalGamma > 0 && b.totalGamma < 0)) {
      const t = -a.totalGamma / (b.totalGamma - a.totalGamma);
      crossings.push({
        price: +(a.price + t * (b.price - a.price)).toFixed(2),
        below: a.totalGamma,
        above: b.totalGamma,
      });
    }
  }

  if (!crossings.length) {
    return {
      ...empty,
      curve,
      note: `No reliable Gamma Flip nearby — aggregate gamma never changes sign between ${lo.toFixed(2)} and ${hi.toFixed(2)}.`,
      confidenceLabel: "None",
    };
  }

  const chosen = crossings.reduce((best, c) =>
    Math.abs(c.price - spot) < Math.abs(best.price - spot) ? c : best,
  );
  const edge =
    chosen.price <= lo + (hi - lo) * 0.02 || chosen.price >= hi - (hi - lo) * 0.02;

  return {
    strike: chosen.price,
    belowGamma: chosen.below,
    aboveGamma: chosen.above,
    method: "Aggregate gamma zero-crossing interpolation",
    curve,
    note: edge ? "Low confidence — crossing sits at the edge of the scanned price range." : null,
    confidenceLabel: edge ? "Low" : "High",
  };
}
