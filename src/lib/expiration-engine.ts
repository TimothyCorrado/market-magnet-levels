// Expiration Engine v1
// Pure helpers that derive per-expiration metrics from a fully-loaded
// OptionsData chain. NEVER restrict the input to a visible strike window —
// the visible window only controls what is rendered.
//
// Consumers: MarketStructureCard, ExpirationComparison, AlertsPanel.

import type { OptionsData, StrikeRow } from "@/lib/options.functions";

export type ExpirationMetrics = {
  ticker: string;
  expiration: string;
  dte: number;
  price: number;

  putWall: number | null;
  callWall: number | null;
  magnet: number | null;
  gammaWall: number | null;

  /** Strike where call gamma flips below put gamma when walking up from spot. */
  gammaFlipZone: number | null;

  /** Strongest positive / supportive gamma strike (call-side). */
  strongestPositiveGamma: number | null;
  /** Strongest destabilizing gamma strike (put-side near/below spot). */
  strongestNegativeGamma: number | null;

  /** ATM straddle-implied 1-σ expected move (absolute $). */
  expectedMove: number | null;

  /** 0-100. <30 magnet-driven, 30-60 mixed, 60-100 gamma-driven. */
  dominanceScore: number;
  dominanceLabel: "Magnet Driven" | "Mixed" | "Gamma Driven";

  /** Auto day-type with confidence 0-100. */
  dayType:
    | "Magnet Day"
    | "Gamma Day"
    | "Trend Day"
    | "Range Day"
    | "Balanced Day"
    | "Wall Expansion Day"
    | "Wall Compression Day";
  dayTypeConfidence: number;
};

function dteFromIso(iso: string): number {
  const t = new Date(iso + "T16:00:00-04:00").getTime();
  const ms = t - Date.now();
  return Math.max(0, Math.round(ms / 86400000));
}

function topBy<T>(rows: T[], key: (r: T) => number): T | null {
  if (!rows.length) return null;
  return rows.slice().sort((a, b) => key(b) - key(a))[0];
}

function gammaProxy(s: StrikeRow): number {
  // Gamma proxy: weight by inverse distance to spot * total OI presence.
  return (s.callOI || 0) + (s.putOI || 0);
}

export function computeExpirationMetrics(data: OptionsData): ExpirationMetrics {
  const price = data.price;
  const strikes = data.strikes ?? [];

  const above = strikes.filter((s) => s.strike > price);
  const below = strikes.filter((s) => s.strike < price);

  const callWall = topBy(above, (s) => s.callOI)?.strike ?? null;
  const putWall = topBy(below, (s) => s.putOI)?.strike ?? null;
  const magnet = topBy(strikes, (s) => (s.callOI || 0) + (s.putOI || 0))?.strike ?? null;

  // Gamma wall: strike with the biggest combined gamma proxy weighted by proximity.
  const withGamma = strikes.map((s) => {
    const dist = Math.abs(s.strike - price) / price;
    const proximity = 1 / (1 + dist * 50);
    return { s, score: gammaProxy(s) * proximity };
  });
  const gammaWall = topBy(withGamma, (x) => x.score)?.s.strike ?? null;

  // Gamma flip zone: walking up from spot, first strike where put OI starts
  // dominating call OI.
  let gammaFlipZone: number | null = null;
  const sortedAbove = above.slice().sort((a, b) => a.strike - b.strike);
  for (const s of sortedAbove) {
    if ((s.putOI || 0) > (s.callOI || 0)) {
      gammaFlipZone = s.strike;
      break;
    }
  }
  if (gammaFlipZone == null) {
    const sortedBelow = below.slice().sort((a, b) => b.strike - a.strike);
    for (const s of sortedBelow) {
      if ((s.callOI || 0) > (s.putOI || 0)) {
        gammaFlipZone = s.strike;
        break;
      }
    }
  }

  const strongestPositiveGamma =
    topBy(above, (s) => s.callOI * (1 / (1 + Math.abs(s.strike - price))))?.strike ?? null;
  const strongestNegativeGamma =
    topBy(below, (s) => s.putOI * (1 / (1 + Math.abs(s.strike - price))))?.strike ?? null;

  // Expected move: ATM straddle premium (rough).
  let expectedMove: number | null = null;
  const atm = strikes
    .slice()
    .sort((a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price))[0];
  if (atm) {
    const cMid =
      atm.callBid != null && atm.callAsk != null
        ? (atm.callBid + atm.callAsk) / 2
        : (atm.callLast ?? null);
    const pMid =
      atm.putBid != null && atm.putAsk != null
        ? (atm.putBid + atm.putAsk) / 2
        : (atm.putLast ?? null);
    if (cMid != null && pMid != null) expectedMove = cMid + pMid;
  }

  // Dominance score: fraction of total OI clustered in top 3 gamma strikes.
  const totalOI = strikes.reduce((a, s) => a + (s.callOI || 0) + (s.putOI || 0), 0) || 1;
  const top3GammaOI = withGamma
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .reduce((a, x) => a + (x.s.callOI || 0) + (x.s.putOI || 0), 0);
  const concentration = top3GammaOI / totalOI; // 0-1
  const dominanceScore = Math.round(Math.min(100, Math.max(0, concentration * 180)));
  const dominanceLabel: ExpirationMetrics["dominanceLabel"] =
    dominanceScore < 30 ? "Magnet Driven" : dominanceScore < 60 ? "Mixed" : "Gamma Driven";

  // Day type heuristic.
  const wallSpread =
    callWall != null && putWall != null ? Math.abs(callWall - putWall) / price : null;
  let dayType: ExpirationMetrics["dayType"] = "Balanced Day";
  let confidence = 50;
  if (dominanceScore >= 60) {
    dayType = "Gamma Day";
    confidence = 60 + Math.min(30, dominanceScore - 60);
  } else if (dominanceScore < 30) {
    dayType = "Magnet Day";
    confidence = 55 + (30 - dominanceScore);
  } else if (wallSpread != null && wallSpread < 0.005) {
    dayType = "Wall Compression Day";
    confidence = 70;
  } else if (wallSpread != null && wallSpread > 0.02) {
    dayType = "Wall Expansion Day";
    confidence = 65;
  } else if (expectedMove != null && expectedMove / price > 0.012) {
    dayType = "Trend Day";
    confidence = 60;
  } else if (expectedMove != null && expectedMove / price < 0.004) {
    dayType = "Range Day";
    confidence = 62;
  }

  return {
    ticker: data.ticker,
    expiration: data.expiration,
    dte: dteFromIso(data.expiration),
    price,
    putWall,
    callWall,
    magnet,
    gammaWall,
    gammaFlipZone,
    strongestPositiveGamma,
    strongestNegativeGamma,
    expectedMove,
    dominanceScore,
    dominanceLabel,
    dayType,
    dayTypeConfidence: Math.round(Math.min(95, confidence)),
  };
}
