// Client-side helpers for turning paired chain snapshots into a
// positioning-change feed and a top-of-page institutional summary.

import type { ChainSnapshotRow, SnapStrike } from "@/lib/positioning.functions";

export type WallMigration = {
  symbol: string;
  callWallPrev: number | null;
  callWallNow: number | null;
  putWallPrev: number | null;
  putWallNow: number | null;
  gammaWallPrev: number | null;
  gammaWallNow: number | null;
};

export type PositioningChange = {
  symbol: string;
  expiration: string;
  strike: number;
  callOIYesterday: number;
  callOIToday: number;
  deltaCallOI: number;
  putOIYesterday: number;
  putOIToday: number;
  deltaPutOI: number;
  netGEXYesterday: number;
  netGEXToday: number;
  deltaNetGEX: number;
  spotToday: number | null;
  interpretation:
    | "Institutional Bullish Positioning"
    | "Institutional Defensive Positioning"
    | "Bullish Hedge Unwind"
    | "Bearish Hedge Unwind"
    | "Mixed / Roll Activity"
    | "Minor Change";
  absChange: number; // ranking metric
};

export type PositioningSummary = {
  bias: "Bullish" | "Bearish" | "Neutral";
  reasons: { label: string; detail: string }[];
};

type Pair = {
  symbol: string;
  expiration: string;
  spotToday: number | null;
  spotYesterday: number | null;
  todayMap: Map<number, SnapStrike>;
  priorMap: Map<number, SnapStrike>;
};

function indexStrikes(s: SnapStrike[]): Map<number, SnapStrike> {
  const m = new Map<number, SnapStrike>();
  for (const r of s) m.set(r.k, r);
  return m;
}

function classify(
  dCall: number,
  dPut: number,
  netGexToday: number,
  strike: number,
  spot: number | null,
): PositioningChange["interpretation"] {
  const ac = Math.abs(dCall);
  const ap = Math.abs(dPut);
  const dominant = Math.max(ac, ap);
  if (dominant < 500) return "Minor Change";

  // Above-price call adds = bullish positioning; below-price put adds = defensive.
  if (dCall > 0 && ac >= ap * 1.5) {
    if (spot != null && strike >= spot) return "Institutional Bullish Positioning";
    return netGexToday >= 0 ? "Institutional Bullish Positioning" : "Mixed / Roll Activity";
  }
  if (dPut > 0 && ap >= ac * 1.5) {
    if (spot != null && strike <= spot) return "Institutional Defensive Positioning";
    return netGexToday < 0 ? "Institutional Defensive Positioning" : "Mixed / Roll Activity";
  }
  if (dCall < 0 && ac >= ap * 1.5) return "Bullish Hedge Unwind";
  if (dPut < 0 && ap >= ac * 1.5) return "Bearish Hedge Unwind";
  return "Mixed / Roll Activity";
}

export function buildPositioningChanges(
  today: ChainSnapshotRow[],
  prior: ChainSnapshotRow[],
): PositioningChange[] {
  const priorByKey = new Map<string, ChainSnapshotRow>();
  for (const p of prior) priorByKey.set(`${p.symbol}|${p.expiration}`, p);

  const pairs: Pair[] = [];
  for (const t of today) {
    const p = priorByKey.get(`${t.symbol}|${t.expiration}`);
    if (!p) continue;
    pairs.push({
      symbol: t.symbol,
      expiration: t.expiration,
      spotToday: t.spot,
      spotYesterday: p.spot,
      todayMap: indexStrikes(t.strikes ?? []),
      priorMap: indexStrikes(p.strikes ?? []),
    });
  }

  const out: PositioningChange[] = [];
  for (const pair of pairs) {
    const strikes = new Set<number>();
    pair.todayMap.forEach((_, k) => strikes.add(k));
    pair.priorMap.forEach((_, k) => strikes.add(k));

    for (const k of strikes) {
      const t = pair.todayMap.get(k);
      const y = pair.priorMap.get(k);
      const callToday = t?.co ?? 0;
      const callYest = y?.co ?? 0;
      const putToday = t?.po ?? 0;
      const putYest = y?.po ?? 0;
      const dCall = callToday - callYest;
      const dPut = putToday - putYest;
      const netToday = t?.ng ?? 0;
      const netYest = y?.ng ?? 0;
      const absChange = Math.abs(dCall) + Math.abs(dPut);
      if (absChange < 250) continue; // discard noise

      out.push({
        symbol: pair.symbol,
        expiration: pair.expiration,
        strike: k,
        callOIYesterday: callYest,
        callOIToday: callToday,
        deltaCallOI: dCall,
        putOIYesterday: putYest,
        putOIToday: putToday,
        deltaPutOI: dPut,
        netGEXYesterday: netYest,
        netGEXToday: netToday,
        deltaNetGEX: netToday - netYest,
        spotToday: pair.spotToday,
        interpretation: classify(dCall, dPut, netToday, k, pair.spotToday),
        absChange,
      });
    }
  }

  out.sort((a, b) => b.absChange - a.absChange);
  return out;
}

export function summarisePositioning(
  changes: PositioningChange[],
): PositioningSummary {
  const reasons: { label: string; detail: string }[] = [];
  if (changes.length === 0) {
    return { bias: "Neutral", reasons };
  }

  const biggestCall = changes
    .filter((c) => c.deltaCallOI > 0)
    .sort((a, b) => b.deltaCallOI - a.deltaCallOI)[0];
  const biggestPut = changes
    .filter((c) => c.deltaPutOI > 0)
    .sort((a, b) => b.deltaPutOI - a.deltaPutOI)[0];
  const biggestGexUp = changes
    .filter((c) => c.deltaNetGEX > 0)
    .sort((a, b) => b.deltaNetGEX - a.deltaNetGEX)[0];
  const biggestGexDown = changes
    .filter((c) => c.deltaNetGEX < 0)
    .sort((a, b) => a.deltaNetGEX - b.deltaNetGEX)[0];

  if (biggestCall) {
    reasons.push({
      label: "Largest New Call Position",
      detail: `${biggestCall.symbol} ${biggestCall.strike} (+${Math.round(
        biggestCall.deltaCallOI,
      ).toLocaleString()} call OI, ${biggestCall.expiration})`,
    });
  }
  if (biggestPut) {
    reasons.push({
      label: "Largest New Put Position",
      detail: `${biggestPut.symbol} ${biggestPut.strike} (+${Math.round(
        biggestPut.deltaPutOI,
      ).toLocaleString()} put OI, ${biggestPut.expiration})`,
    });
  }
  if (biggestGexUp) {
    reasons.push({
      label: "Largest GEX Increase",
      detail: `${biggestGexUp.symbol} ${biggestGexUp.strike} (Δ net GEX +${biggestGexUp.deltaNetGEX.toExponential(2)})`,
    });
  }
  if (biggestGexDown) {
    reasons.push({
      label: "Largest GEX Decrease",
      detail: `${biggestGexDown.symbol} ${biggestGexDown.strike} (Δ net GEX ${biggestGexDown.deltaNetGEX.toExponential(2)})`,
    });
  }

  // SPX/SPY confluence — strikes where both symbols moved in the same direction.
  const spxStrikes = new Map<number, PositioningChange>();
  changes.filter((c) => c.symbol === "SPX").forEach((c) => spxStrikes.set(c.strike, c));
  const conf = changes
    .filter((c) => c.symbol === "SPY")
    .map((spy) => {
      // SPX strike ≈ SPY * 10; rough match within ±2 SPX points.
      const target = spy.strike * 10;
      let best: PositioningChange | null = null;
      let bestDelta = Infinity;
      spxStrikes.forEach((s) => {
        const d = Math.abs(s.strike - target);
        if (d < bestDelta && d <= 2.5) {
          best = s;
          bestDelta = d;
        }
      });
      if (!best) return null;
      const sameDir =
        (spy.deltaCallOI > 0 && (best as PositioningChange).deltaCallOI > 0) ||
        (spy.deltaPutOI > 0 && (best as PositioningChange).deltaPutOI > 0);
      if (!sameDir) return null;
      return { spy, spx: best as PositioningChange };
    })
    .filter(Boolean) as { spy: PositioningChange; spx: PositioningChange }[];

  conf.sort(
    (a, b) =>
      Math.max(b.spy.absChange, b.spx.absChange) - Math.max(a.spy.absChange, a.spx.absChange),
  );
  if (conf[0]) {
    const c = conf[0];
    reasons.push({
      label: "Largest SPX/SPY Confluence",
      detail: `SPY ${c.spy.strike} ↔ SPX ${c.spx.strike} (${c.spy.interpretation})`,
    });
  }

  // Bias: sum signed weights of the top 10 changes.
  const top = changes.slice(0, 10);
  let score = 0;
  for (const c of top) {
    let s = 0;
    if (c.interpretation === "Institutional Bullish Positioning") s = 1;
    else if (c.interpretation === "Institutional Defensive Positioning") s = -1;
    else if (c.interpretation === "Bullish Hedge Unwind") s = -0.5;
    else if (c.interpretation === "Bearish Hedge Unwind") s = 0.5;
    score += s * (c.absChange / 1000);
  }
  const bias: PositioningSummary["bias"] =
    score > 5 ? "Bullish" : score < -5 ? "Bearish" : "Neutral";

  return { bias, reasons };
}

// Aggregate per-symbol wall positions from a snapshot bundle (rows for one
// symbol, possibly multiple expirations). Picks the nearest expiration to
// "now" by sorting expirations and choosing the first today-or-future one.
function aggregateSymbolWalls(rows: ChainSnapshotRow[]): {
  callWall: number | null;
  putWall: number | null;
  gammaWall: number | null;
  spot: number | null;
} {
  if (rows.length === 0) return { callWall: null, putWall: null, gammaWall: null, spot: null };
  // Pick the earliest expiration as primary (front-month-ish).
  const sorted = rows.slice().sort((a, b) => a.expiration.localeCompare(b.expiration));
  const primary = sorted[0];
  const strikes = primary.strikes ?? [];
  if (strikes.length === 0) {
    return { callWall: null, putWall: null, gammaWall: null, spot: primary.spot };
  }
  const callWall = strikes.reduce<SnapStrike | null>(
    (a, b) => (!a || b.co > a.co ? b : a),
    null,
  );
  const putWall = strikes.reduce<SnapStrike | null>(
    (a, b) => (!a || b.po > a.po ? b : a),
    null,
  );
  const gammaWall = strikes.reduce<SnapStrike | null>(
    (a, b) => (!a || Math.abs(b.ng) > Math.abs(a.ng) ? b : a),
    null,
  );
  return {
    callWall: callWall?.k ?? null,
    putWall: putWall?.k ?? null,
    gammaWall: gammaWall?.k ?? null,
    spot: primary.spot,
  };
}

export function buildWallMigration(
  symbol: string,
  today: ChainSnapshotRow[],
  prior: ChainSnapshotRow[],
): WallMigration {
  const sym = symbol.toUpperCase();
  const t = aggregateSymbolWalls(today.filter((r) => r.symbol === sym));
  const p = aggregateSymbolWalls(prior.filter((r) => r.symbol === sym));
  return {
    symbol: sym,
    callWallPrev: p.callWall,
    callWallNow: t.callWall,
    putWallPrev: p.putWall,
    putWallNow: t.putWall,
    gammaWallPrev: p.gammaWall,
    gammaWallNow: t.gammaWall,
  };
}
