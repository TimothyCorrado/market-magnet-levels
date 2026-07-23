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

export type Interpretation =
  | "Upside positioning added"
  | "Downside protection added"
  | "Upside exposure reduced"
  | "Downside protection removed"
  | "Gamma support increased"
  | "Gamma resistance increased"
  | "Positioning mixed"
  | "Minor change";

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
  distanceFromSpot: number | null;
  interpretation: Interpretation;
  absChange: number;
  /** ISO timestamp of the current snapshot used for this row (UTC). */
  currentSnapshotAt: string | null;
  /** ISO timestamp of the previous snapshot used for this row (UTC). */
  previousSnapshotAt: string | null;
};


export type InstitutionalBias =
  | "Upside Positioning Added"
  | "Downside Protection Added"
  | "Positioning Reduced"
  | "Mixed / Neutral";

export type PositioningSummary = {
  bias: InstitutionalBias;
  reasons: { label: string; detail: string }[];
};

type Pair = {
  symbol: string;
  expiration: string;
  spotToday: number | null;
  spotYesterday: number | null;
  todayMap: Map<number, SnapStrike>;
  priorMap: Map<number, SnapStrike>;
  currentSnapshotAt: string | null;
  previousSnapshotAt: string | null;
};


function indexStrikes(s: SnapStrike[]): Map<number, SnapStrike> {
  const m = new Map<number, SnapStrike>();
  for (const r of s) m.set(r.k, r);
  return m;
}

function classify(
  dCall: number,
  dPut: number,
  dNetGex: number,
  strike: number,
  spot: number | null,
): Interpretation {
  const ac = Math.abs(dCall);
  const ap = Math.abs(dPut);
  const dominant = Math.max(ac, ap);
  if (dominant < 500) return "Minor change";
  const above = spot != null ? strike >= spot : true;

  // Strong call adds above price → upside positioning. Below price call adds
  // typically reflect dealer hedging / gamma support.
  if (dCall > 0 && ac >= ap * 1.5) {
    if (above) return "Upside positioning added";
    return "Gamma support increased";
  }
  // Strong put adds below price → defensive. Above price put adds → resistance.
  if (dPut > 0 && ap >= ac * 1.5) {
    if (!above) return "Downside protection added";
    return "Gamma resistance increased";
  }
  if (dCall < 0 && ac >= ap * 1.5) return "Upside exposure reduced";
  if (dPut < 0 && ap >= ac * 1.5) return "Downside protection removed";
  // Both moved similarly — let GEX direction decide if it dominates.
  if (Math.abs(dNetGex) > 0 && (ac + ap) > 1000) {
    return dNetGex > 0 ? "Gamma support increased" : "Gamma resistance increased";
  }
  return "Positioning mixed";
}

export function buildPositioningChanges(
  today: ChainSnapshotRow[],
  prior: ChainSnapshotRow[],
): PositioningChange[] {
  const priorByKey = new Map<string, ChainSnapshotRow>();
  for (const p of prior) priorByKey.set(`${p.symbol}|${p.expiration}`, p);

  // Snapshots are stored per (symbol, expiration) but a single collection run
  // captures all expirations for a symbol within seconds. Treat the max
  // captured_at across a symbol's rows as THE snapshot timestamp for that
  // symbol's comparison, so every row in the delta table for a given symbol
  // shows the same snapshot time instead of leaking per-expiration insert times.
  const maxTsBySymbol = (rows: ChainSnapshotRow[]) => {
    const m = new Map<string, string>();
    for (const r of rows) {
      const ts = r.captured_at ?? null;
      if (!ts) continue;
      const cur = m.get(r.symbol);
      if (!cur || ts > cur) m.set(r.symbol, ts);
    }
    return m;
  };
  const todayTsBySym = maxTsBySymbol(today);
  const priorTsBySym = maxTsBySymbol(prior);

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
      currentSnapshotAt: todayTsBySym.get(t.symbol) ?? t.captured_at ?? null,
      previousSnapshotAt: priorTsBySym.get(p.symbol) ?? p.captured_at ?? null,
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
      const dNet = netToday - netYest;
      const absChange = Math.abs(dCall) + Math.abs(dPut);
      if (absChange < 250) continue;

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
        deltaNetGEX: dNet,
        spotToday: pair.spotToday,
        distanceFromSpot: pair.spotToday != null ? k - pair.spotToday : null,
        interpretation: classify(dCall, dPut, dNet, k, pair.spotToday),
        absChange,
        currentSnapshotAt: pair.currentSnapshotAt,
        previousSnapshotAt: pair.previousSnapshotAt,

      });
    }
  }

  out.sort((a, b) => b.absChange - a.absChange);
  return out;
}

export function summarisePositioning(
  changes: PositioningChange[],
  wallMigrations: WallMigration[] = [],
): PositioningSummary {
  const reasons: { label: string; detail: string }[] = [];
  if (changes.length === 0) {
    return { bias: "Mixed / Neutral", reasons };
  }

  const fmtInt = (n: number) => Math.round(n).toLocaleString();

  const biggestCallAdd = changes
    .filter((c) => c.deltaCallOI > 0)
    .sort((a, b) => b.deltaCallOI - a.deltaCallOI)[0];
  const biggestPutAdd = changes
    .filter((c) => c.deltaPutOI > 0)
    .sort((a, b) => b.deltaPutOI - a.deltaPutOI)[0];
  const biggestCallCut = changes
    .filter((c) => c.deltaCallOI < 0)
    .sort((a, b) => a.deltaCallOI - b.deltaCallOI)[0];
  const biggestPutCut = changes
    .filter((c) => c.deltaPutOI < 0)
    .sort((a, b) => a.deltaPutOI - b.deltaPutOI)[0];
  const biggestGexUp = changes
    .filter((c) => c.deltaNetGEX > 0)
    .sort((a, b) => b.deltaNetGEX - a.deltaNetGEX)[0];
  const biggestGexDown = changes
    .filter((c) => c.deltaNetGEX < 0)
    .sort((a, b) => a.deltaNetGEX - b.deltaNetGEX)[0];

  if (biggestCallAdd) {
    reasons.push({
      label: "Largest New Call Position",
      detail: `${biggestCallAdd.symbol} ${biggestCallAdd.strike} (+${fmtInt(biggestCallAdd.deltaCallOI)} OI, ${biggestCallAdd.expiration})`,
    });
  }
  if (biggestPutAdd) {
    reasons.push({
      label: "Largest New Put Position",
      detail: `${biggestPutAdd.symbol} ${biggestPutAdd.strike} (+${fmtInt(biggestPutAdd.deltaPutOI)} OI, ${biggestPutAdd.expiration})`,
    });
  }
  if (biggestCallCut) {
    reasons.push({
      label: "Largest Call OI Reduction",
      detail: `${biggestCallCut.symbol} ${biggestCallCut.strike} (${fmtInt(biggestCallCut.deltaCallOI)} OI, ${biggestCallCut.expiration})`,
    });
  }
  if (biggestPutCut) {
    reasons.push({
      label: "Largest Put OI Reduction",
      detail: `${biggestPutCut.symbol} ${biggestPutCut.strike} (${fmtInt(biggestPutCut.deltaPutOI)} OI, ${biggestPutCut.expiration})`,
    });
  }
  if (biggestGexUp) {
    reasons.push({
      label: "Largest Positive GEX Change",
      detail: `${biggestGexUp.symbol} ${biggestGexUp.strike} (Δ net GEX +${biggestGexUp.deltaNetGEX.toExponential(2)})`,
    });
  }
  if (biggestGexDown) {
    reasons.push({
      label: "Largest Negative GEX Change",
      detail: `${biggestGexDown.symbol} ${biggestGexDown.strike} (Δ net GEX ${biggestGexDown.deltaNetGEX.toExponential(2)})`,
    });
  }

  // Biggest wall migration across symbols.
  type WallDelta = { symbol: string; wall: string; prev: number; now: number; delta: number };
  const wallDeltas: WallDelta[] = [];
  for (const w of wallMigrations) {
    const add = (name: string, prev: number | null, now: number | null) => {
      if (prev == null || now == null) return;
      wallDeltas.push({ symbol: w.symbol, wall: name, prev, now, delta: now - prev });
    };
    add("Call Wall", w.callWallPrev, w.callWallNow);
    add("Put Wall", w.putWallPrev, w.putWallNow);
    add("Gamma Wall", w.gammaWallPrev, w.gammaWallNow);
  }
  wallDeltas.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  if (wallDeltas[0] && Math.abs(wallDeltas[0].delta) > 0) {
    const w = wallDeltas[0];
    reasons.push({
      label: "Biggest Wall Migration",
      detail: `${w.symbol} ${w.wall} ${w.prev.toFixed(2)} → ${w.now.toFixed(2)} (${w.delta >= 0 ? "+" : ""}${w.delta.toFixed(2)})`,
    });
  }

  // SPX/SPY confluence: strikes where both symbols moved the same direction
  // (SPX strike ≈ SPY * 10, within ±2.5 SPX points).
  const spxStrikes = new Map<number, PositioningChange>();
  changes.filter((c) => c.symbol === "SPX").forEach((c) => spxStrikes.set(c.strike, c));
  const conf: { spy: PositioningChange; spx: PositioningChange }[] = [];
  changes
    .filter((c) => c.symbol === "SPY")
    .forEach((spy) => {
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
      if (!best) return;
      const sameDir =
        (spy.deltaCallOI > 0 && (best as PositioningChange).deltaCallOI > 0) ||
        (spy.deltaPutOI > 0 && (best as PositioningChange).deltaPutOI > 0);
      if (sameDir) conf.push({ spy, spx: best });
    });
  conf.sort(
    (a, b) =>
      Math.max(b.spy.absChange, b.spx.absChange) - Math.max(a.spy.absChange, a.spx.absChange),
  );
  if (conf[0]) {
    const c = conf[0];
    reasons.push({
      label: "Top SPX/SPY Confluence Level",
      detail: `SPY ${c.spy.strike} ↔ SPX ${c.spx.strike} (${c.spy.interpretation})`,
    });
  }

  // Bias: sum signed weights of top 10.
  const top = changes.slice(0, 10);
  let upside = 0;
  let downside = 0;
  let reduction = 0;
  for (const c of top) {
    const w = c.absChange / 1000;
    switch (c.interpretation) {
      case "Upside positioning added":
      case "Gamma support increased":
        upside += w;
        break;
      case "Downside protection added":
      case "Gamma resistance increased":
        downside += w;
        break;
      case "Upside exposure reduced":
      case "Downside protection removed":
        reduction += w;
        break;
      default:
        break;
    }
  }
  let bias: InstitutionalBias = "Mixed / Neutral";
  const maxSignal = Math.max(upside, downside, reduction);
  if (maxSignal >= 3) {
    if (maxSignal === upside && upside > downside * 1.3) bias = "Upside Positioning Added";
    else if (maxSignal === downside && downside > upside * 1.3) bias = "Downside Protection Added";
    else if (maxSignal === reduction && reduction > Math.max(upside, downside))
      bias = "Positioning Reduced";
  }

  return { bias, reasons };
}

// Aggregate per-symbol wall positions from a snapshot bundle.
function aggregateSymbolWalls(rows: ChainSnapshotRow[]): {
  callWall: number | null;
  putWall: number | null;
  gammaWall: number | null;
  spot: number | null;
} {
  if (rows.length === 0) return { callWall: null, putWall: null, gammaWall: null, spot: null };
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
