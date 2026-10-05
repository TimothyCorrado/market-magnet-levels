// GEX Engine — single source of truth for Gamma Exposure.
//
//   Call GEX  =        γ_call × OI_call × 100 × S
//   Put  GEX  = −1   × γ_put  × OI_put  × 100 × S
//   Net  GEX  = Call GEX + Put GEX
//
// Always operate on the FULL chain. Visible-window slicing is a UI concern.

import type { OptionsData, StrikeRow } from "@/lib/options.functions";

export type GexSource = "real" | "calculated" | "missing";

export type GexRow = {
  strike: number;
  callOI: number;
  putOI: number;
  callGamma: number;
  putGamma: number;
  callGEX: number;
  putGEX: number;
  netGEX: number;
  source: GexSource;
};

export type GammaFlipCrossing = {
  strike: number;       // strike at which cumulative crossed zero (interpolated)
  prevStrike: number;   // strike just before the crossing
  prevCum: number;      // cumulative netGEX at prevStrike
  cum: number;          // cumulative netGEX at strike
  direction: "neg→pos" | "pos→neg";
};

export type GammaFlipDebug = {
  cumulative: { strike: number; netGEX: number; cum: number }[];
  crossings: GammaFlipCrossing[];
  chosen: GammaFlipCrossing | null;
  reason: string;
};

export type OIStrikeRow = {
  strike: number;
  callOI: number;
  putOI: number;
  totalOI: number;
};

export type OILevels = {
  callWall: number | null;     // strike with highest Call OI
  putWall: number | null;      // strike with highest Put OI
  magnet: number | null;       // strike with highest Call+Put OI
  topCallOI: OIStrikeRow[];    // top 5
  topPutOI: OIStrikeRow[];     // top 5
  topTotalOI: OIStrikeRow[];   // top 5
};

/**
 * Compute OI-based walls from a subset of rows.
 * Pass `windowPct` (e.g. 0.02 = ±2%) to restrict to strikes near spot.
 * Pass `windowPct: null` for full chain (structural).
 */
export function computeOIWalls(
  rows: { strike: number; callOI: number; putOI: number }[],
  spot: number,
  windowPct: number | null,
): {
  callWall: number | null;
  putWall: number | null;
  magnet: number | null;
  rowsUsed: number;
  rowsTotal: number;
  minStrike: number | null;
  maxStrike: number | null;
} {
  const total = rows.length;
  const filtered =
    windowPct == null
      ? rows
      : rows.filter((r) => Math.abs(r.strike - spot) <= spot * windowPct);
  if (!filtered.length) {
    return { callWall: null, putWall: null, magnet: null, rowsUsed: 0, rowsTotal: total, minStrike: null, maxStrike: null };
  }
  let cw = filtered[0], pw = filtered[0], mg = filtered[0];
  let cwV = -1, pwV = -1, mgV = -1;
  for (const r of filtered) {
    if (r.callOI > cwV) { cwV = r.callOI; cw = r; }
    if (r.putOI > pwV) { pwV = r.putOI; pw = r; }
    const tot = r.callOI + r.putOI;
    if (tot > mgV) { mgV = tot; mg = r; }
  }
  const strikes = filtered.map((r) => r.strike);
  return {
    callWall: cwV > 0 ? cw.strike : null,
    putWall: pwV > 0 ? pw.strike : null,
    magnet: mgV > 0 ? mg.strike : null,
    rowsUsed: filtered.length,
    rowsTotal: total,
    minStrike: Math.min(...strikes),
    maxStrike: Math.max(...strikes),
  };
}

export type GexStructure = {
  spot: number;
  rows: GexRow[];
  totalGEX: number;
  gammaWall: number | null;       // strike with strongest |netGEX| (dealer hedging concentration)
  callWall: number | null;        // legacy: strongest +netGEX above spot (kept for back-compat)
  putWall: number | null;         // legacy: strongest −netGEX below spot
  gammaFlip: number | null;       // crossing closest to spot, or null
  gammaFlipDebug: GammaFlipDebug; // full audit trail
  /** Confidence in the gamma flip level: "none" = no crossing, "low" = crossing
   *  far from spot or at the edge of the loaded chain, "high" = usable. */
  gammaFlipConfidence: "high" | "low" | "none";
  gammaFlipNote: string | null;
  topPosStrike: number | null;
  topNegStrike: number | null;
  largestPositive: number;
  largestNegative: number;
  oi: OILevels;                   // OI-based institutional walls
  quality: {
    realPct: number;
    calculatedPct: number;
    missingPct: number;
    overall: "Real Gamma" | "Calculated Gamma" | "Missing Data";
    oiProxy: boolean;
    feed: "CBOE Delayed" | "Yahoo Finance" | "Unknown";
  };
};

// Standard normal PDF
function normPdf(x: number) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Black-Scholes gamma (per-share). T in years, sigma annualised. */
export function bsGamma(S: number, K: number, T: number, sigma: number, r = 0.04): number {
  if (!S || !K || !T || !sigma || sigma <= 0 || T <= 0) return 0;
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T));
  return normPdf(d1) / (S * sigma * Math.sqrt(T));
}

/**
 * Premarket IV guard. Yahoo reports IV ≈ 0 (0.0000–0.0156) overnight, which
 * makes bsGamma ≈ 0 and collapses Net GEX to $K. When IV is implausibly low,
 * fall back to the last valid IV seen for that expiration (browser cache),
 * else a 0.15 floor. Real IV (≥ 0.05) always passes through untouched.
 */
export function getSafeIV(iv: number, expirationDate: string): number {
  if (iv >= 0.05) {
    if (typeof window !== "undefined") {
      try { localStorage.setItem(`LAST_VALID_IV:${expirationDate}`, iv.toString()); } catch { /* ignore */ }
    }
    return iv;
  }
  if (typeof window !== "undefined") {
    try {
      const cached = parseFloat(localStorage.getItem(`LAST_VALID_IV:${expirationDate}`) || "0");
      if (cached >= 0.08) return cached;
    } catch { /* ignore */ }
  }
  return 0.15; // floor
}

/** True when Yahoo's reported IV is in the broken premarket range. */
export const isFlooredIV = (iv: number) => iv < 0.05;

function dteYears(expirationIso: string): number {
  const ms = new Date(expirationIso + "T16:00:00-04:00").getTime() - Date.now();
  return Math.max(ms / (365 * 24 * 3600 * 1000), 1 / 365);
}

/** Compute GEX rows from an existing OptionsData (uses stored gamma when present). */
export function computeGEX(data: OptionsData, livePrice?: number | null): GexStructure {
  const spot = livePrice && isFinite(livePrice) && livePrice > 0 ? livePrice : data.price;
  const T = dteYears(data.expiration);
  const proxy = data.oiSource === "proxy-premium";

  const rows: GexRow[] = [];
  let realCount = 0;
  let calcCount = 0;
  let missingCount = 0;

  for (const s of data.strikes as StrikeRow[]) {
    let callGamma = s.callGamma;
    let putGamma = s.putGamma;
    let source: GexSource = "real";

    if (!callGamma || !isFinite(callGamma)) {
      callGamma = s.callIV ? bsGamma(spot, s.strike, T, getSafeIV(s.callIV, data.expiration)) : 0;
      source = callGamma ? "calculated" : "missing";
    }
    if (!putGamma || !isFinite(putGamma)) {
      putGamma = s.putIV ? bsGamma(spot, s.strike, T, getSafeIV(s.putIV, data.expiration)) : 0;
      if (source !== "missing") source = putGamma ? source : "calculated";
    }

    const callGEX = callGamma * (s.callOI || 0) * 100 * spot;
    const putGEX = -1 * putGamma * (s.putOI || 0) * 100 * spot;
    const netGEX = callGEX + putGEX;

    if (!callGamma && !putGamma) {
      missingCount++;
      source = "missing";
    } else if (source === "calculated") calcCount++;
    else realCount++;

    rows.push({
      strike: s.strike,
      callOI: s.callOI || 0,
      putOI: s.putOI || 0,
      callGamma,
      putGamma,
      callGEX,
      putGEX,
      netGEX,
      source,
    });
  }

  const total = realCount + calcCount + missingCount || 1;
  const realPct = realCount / total;
  const calcPct = calcCount / total;
  const missPct = missingCount / total;
  let overall: GexStructure["quality"]["overall"] = "Missing Data";
  if (realPct > 0.8) overall = "Real Gamma";
  else if (realPct + calcPct > 0.5) overall = "Calculated Gamma";

  rows.sort((a, b) => a.strike - b.strike);

  // Structure metrics from full chain
  const above = rows.filter((r) => r.strike > spot);
  const below = rows.filter((r) => r.strike < spot);

  const totalGEX = rows.reduce((a, r) => a + r.netGEX, 0);

  const argMax = <T,>(arr: T[], fn: (x: T) => number): T | null =>
    arr.reduce<T | null>((b, x) => (b == null || fn(x) > fn(b) ? x : b), null);

  // Gamma Wall (GEX-based): strike with the largest absolute Net GEX
  const gammaWallRow = argMax(rows, (r) => Math.abs(r.netGEX));
  // Legacy walls retained for back-compat; UI now prefers OI walls.
  const callWallRow = argMax(above, (r) => r.netGEX);
  const putWallRow = argMax(below, (r) => -r.netGEX);
  const topPosRow = argMax(rows, (r) => r.netGEX);
  const topNegRow = argMax(rows, (r) => -r.netGEX);

  // OI-based institutional walls — always computed across the full chain.
  const oiRows: OIStrikeRow[] = rows.map((r) => ({
    strike: r.strike,
    callOI: r.callOI,
    putOI: r.putOI,
    totalOI: r.callOI + r.putOI,
  }));
  const topCallOI = [...oiRows].sort((a, b) => b.callOI - a.callOI).slice(0, 5);
  const topPutOI = [...oiRows].sort((a, b) => b.putOI - a.putOI).slice(0, 5);
  const topTotalOI = [...oiRows].sort((a, b) => b.totalOI - a.totalOI).slice(0, 5);
  const oi: OILevels = {
    callWall: topCallOI[0]?.callOI ? topCallOI[0].strike : null,
    putWall: topPutOI[0]?.putOI ? topPutOI[0].strike : null,
    magnet: topTotalOI[0]?.totalOI ? topTotalOI[0].strike : null,
    topCallOI,
    topPutOI,
    topTotalOI,
  };

  // Gamma Flip: walk cumulative netGEX low→high, collect every sign change,
  // then pick the crossing whose interpolated strike is closest to spot.
  // Returns null when cumulative never changes sign on the loaded chain.
  const cumulative: { strike: number; netGEX: number; cum: number }[] = [];
  const crossings: GammaFlipCrossing[] = [];
  {
    let cum = 0;
    let prevCum = 0;
    let prevStrike: number | null = null;
    for (const r of rows) {
      prevCum = cum;
      cum += r.netGEX;
      cumulative.push({ strike: r.strike, netGEX: r.netGEX, cum });
      if (
        prevStrike != null &&
        ((prevCum < 0 && cum > 0) || (prevCum > 0 && cum < 0))
      ) {
        const t = -prevCum / (cum - prevCum);
        const xstrike = prevStrike + t * (r.strike - prevStrike);
        crossings.push({
          strike: +xstrike.toFixed(2),
          prevStrike,
          prevCum,
          cum,
          direction: prevCum < 0 ? "neg→pos" : "pos→neg",
        });
      }
      prevStrike = r.strike;
    }
  }

  let chosenCrossing: GammaFlipCrossing | null = null;
  let flipReason = "";
  if (crossings.length === 0) {
    flipReason = "No Gamma Flip Found — cumulative net GEX never changes sign on the loaded chain.";
  } else {
    chosenCrossing = crossings.reduce((best, c) =>
      Math.abs(c.strike - spot) < Math.abs(best.strike - spot) ? c : best,
    );
    flipReason =
      crossings.length === 1
        ? `Single sign change at ${chosenCrossing.strike} (${chosenCrossing.direction}).`
        : `${crossings.length} sign changes detected; chose ${chosenCrossing.strike} as closest to spot ${spot.toFixed(2)}.`;
  }

  const flip: number | null = chosenCrossing?.strike ?? null;

  // Flip reliability: a crossing that lands far from spot, or at the very edge
  // of the loaded strike ladder, is an artifact of incomplete chain coverage
  // rather than a tradable level.
  let gammaFlipConfidence: "high" | "low" | "none" = "none";
  let gammaFlipNote: string | null = null;
  if (flip == null) {
    gammaFlipNote = "No reliable gamma flip nearby";
  } else {
    const minStrike = rows.length ? rows[0].strike : null;
    const maxStrike = rows.length ? rows[rows.length - 1].strike : null;
    const distPct = spot > 0 ? Math.abs(flip - spot) / spot : Infinity;
    const atEdge =
      minStrike != null &&
      maxStrike != null &&
      (flip <= minStrike + (maxStrike - minStrike) * 0.02 ||
        flip >= maxStrike - (maxStrike - minStrike) * 0.02);
    if (distPct > 0.1) {
      gammaFlipConfidence = "low";
      gammaFlipNote = "No reliable gamma flip nearby";
    } else if (atEdge) {
      gammaFlipConfidence = "low";
      gammaFlipNote = "Low confidence — incomplete chain coverage";
    } else {
      gammaFlipConfidence = "high";
    }
  }

  return {
    spot,
    rows,
    totalGEX,
    gammaWall: gammaWallRow?.strike ?? null,
    callWall: callWallRow?.strike ?? null,
    putWall: putWallRow?.strike ?? null,
    gammaFlip: flip,
    gammaFlipDebug: { cumulative, crossings, chosen: chosenCrossing, reason: flipReason },
    gammaFlipConfidence,
    gammaFlipNote,
    topPosStrike: topPosRow?.strike ?? null,
    topNegStrike: topNegRow?.strike ?? null,
    largestPositive: topPosRow?.netGEX ?? 0,
    largestNegative: topNegRow?.netGEX ?? 0,
    oi,
    quality: {
      realPct,
      calculatedPct: calcPct,
      missingPct: missPct,
      overall,
      oiProxy: proxy,
      feed:
        (data.oiSource as string) === "cboe"
          ? "CBOE Delayed"
          : data.oiSource === "yahoo" || data.oiSource === "proxy-premium"
            ? "Yahoo Finance"
            : "Unknown",
    },
  };
}

/** Format a GEX value as 1.2K / 125K / 14.2M / 1.1B */
export function formatGEX(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs)}`;
}

/** Color buckets per spec — strong/mod positive/negative or neutral. */
export function gexCellColor(intensity: number): { bg: string; fg: string } {
  const i = Math.max(-1, Math.min(1, intensity));
  const a = Math.abs(i);
  if (a < 0.08) return { bg: "rgba(120,120,130,0.10)", fg: "rgb(190,190,200)" };
  if (i > 0) {
    if (a > 0.6) return { bg: `rgba(14,120,52,${0.6 + a * 0.35})`, fg: "rgb(225,255,235)" }; // dark green
    return { bg: `rgba(60,170,90,${0.20 + a * 0.45})`, fg: "rgb(220,255,225)" };               // green
  }
  if (a > 0.6) return { bg: `rgba(150,30,40,${0.6 + a * 0.35})`, fg: "rgb(255,225,225)" };   // dark red
  return { bg: `rgba(210,70,80,${0.20 + a * 0.45})`, fg: "rgb(255,225,225)" };                // red
}
