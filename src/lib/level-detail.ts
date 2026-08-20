// Level Detail Engine — explains WHY an institutional level exists.
//
// Pure functions only. Nothing here re-derives the levels themselves: the
// strikes are passed in from the existing OI-wall / GEX calculations so the
// established math is untouched. This module only *describes* a level:
//   observed data (OI, volume, strike, expiration)
//   calculated data (GEX, strength score, distances)
//   inferred data  (dealer hedging behaviour, positioning interpretation)
//
// Every field is tagged with its provenance so the UI can be honest about
// what is measured versus estimated.

import type { OptionsData } from "@/lib/options.functions";
import type { GexStructure, GexRow } from "@/lib/gex-engine";
import type { SnapStrike } from "@/lib/positioning.functions";

export type LevelType = "callWall" | "putWall" | "magnet" | "gammaWall" | "gammaFlip";

export type Provenance = "observed" | "calculated" | "inferred";

export const PROVENANCE_NOTE: Record<Provenance, string> = {
  observed:
    "OBSERVED — reported directly by the options data feed (exchange/consolidated data).",
  calculated:
    "CALCULATED — derived by this app from observed data using a documented formula.",
  inferred:
    "INFERRED — an interpretation of the data. Not directly observed; treat as an estimate.",
};

export type ContractRow = {
  symbol: string;
  strike: number;
  side: "CALL" | "PUT";
  expiration: string;
  /** Today's contract volume (observed). */
  volume: number;
  /** Open interest (observed, end-of-prior-session). */
  oi: number;
  /** Mid price if the feed supplies it (observed). */
  mid: number | null;
  bid: number | null;
  ask: number | null;
  /** volume × mid × 100 (calculated). */
  notional: number | null;
  /** GEX contribution of this contract leg (calculated). */
  gex: number;
  volOI: number | null;
  /** Distance of this contract's strike from the level strike. */
  offset: number;
};

export type StrengthFactor = {
  label: string;
  points: number;
  max: number;
  detail: string;
};

export type ChangeStatus = "STRENGTHENING" | "WEAKENING" | "STABLE" | "NEW" | "REMOVED" | "NO DATA";

export type CrossConfirmation = {
  available: boolean;
  counterpartSymbol: string;
  counterpartStrike: number | null;
  /** Counterpart converted into this level's price scale. */
  equivalent: number | null;
  diff: number | null;
  diffPct: number | null;
  status: "STRONG" | "MODERATE" | "WEAK / DIVERGENT" | "UNAVAILABLE";
  explanation: string;
};

export type LevelDetail = {
  symbol: string;
  type: LevelType;
  typeLabel: string;
  strike: number | null;
  spot: number | null;
  distance: number | null;
  distancePct: number | null;
  expiration: string;
  /** Other expirations in the loaded chain (context only). */
  chainExpirations: number;

  callOI: number;
  putOI: number;
  totalOI: number;
  callVol: number;
  putVol: number;
  totalVol: number;
  volOIRatio: number | null;

  netGEX: number;
  positiveGEX: number;
  negativeGEX: number;

  // Positioning change vs the previous stored snapshot.
  prevCallOI: number | null;
  prevPutOI: number | null;
  deltaCallOI: number | null;
  deltaPutOI: number | null;
  deltaTotalOI: number | null;
  prevNetGEX: number | null;
  deltaNetGEX: number | null;
  changeStatus: ChangeStatus;
  changeNote: string;

  strength: number;
  strengthLabel: "VERY STRONG" | "STRONG" | "MODERATE" | "WEAK";
  strengthFactors: StrengthFactor[];

  why: string;
  dealerBehavior: string;
  contracts: ContractRow[];
  tradeLevelDataAvailable: boolean;
  confirmation: CrossConfirmation;
};

export const LEVEL_LABEL: Record<LevelType, string> = {
  callWall: "Call Wall",
  putWall: "Put Wall",
  magnet: "Magnet",
  gammaWall: "Gamma Wall",
  gammaFlip: "Gamma Flip",
};

function safeDiv(a: number, b: number): number {
  return b > 0 ? a / b : 0;
}

function nearestRow<T extends { strike: number }>(rows: T[], strike: number): T | null {
  let best: T | null = null;
  let bd = Infinity;
  for (const r of rows) {
    const d = Math.abs(r.strike - strike);
    if (d < bd) {
      bd = d;
      best = r;
    }
  }
  return best;
}

function strengthLabelFor(s: number): LevelDetail["strengthLabel"] {
  if (s >= 80) return "VERY STRONG";
  if (s >= 60) return "STRONG";
  if (s >= 35) return "MODERATE";
  return "WEAK";
}

function whyText(type: LevelType, symbol: string, strike: number, windowLabel: string): string {
  switch (type) {
    case "callWall":
      return `${strike} is the ${symbol} Call Wall because it currently holds the largest Call open-interest concentration ${windowLabel}. Large call open interest above spot is commonly treated as an area where upside progress slows, because dealers who are short those calls hedge by selling into strength.`;
    case "putWall":
      return `${strike} is the ${symbol} Put Wall because it currently holds the largest Put open-interest concentration ${windowLabel}. Heavy put open interest below spot often behaves as a downside shelf while that positioning remains in place.`;
    case "magnet":
      return `${strike} is the ${symbol} Magnet because it currently holds the largest total (call + put) options positioning concentration ${windowLabel}. Price often gravitates toward the strike carrying the most open contracts as expiration nears.`;
    case "gammaWall":
      return `${strike} carries the largest absolute net gamma exposure ${windowLabel} for ${symbol}. A gamma concentration of this size is capable of materially affecting dealer hedging behaviour as price approaches it.`;
    case "gammaFlip":
      return `${strike} is approximately where aggregate dealer gamma changes sign for ${symbol}, found by interpolating cumulative net GEX across strikes. Above and below this level, dealer hedging behaviour may change character.`;
  }
}

function dealerText(type: LevelType, netGEX: number): string {
  const pos = netGEX >= 0;
  switch (type) {
    case "gammaFlip":
      return "Estimated dealer hedging behaviour: crossing this area may change whether hedging tends to suppress or amplify price movement. Above the flip, hedging is typically volatility-dampening; below it, hedging typically adds to the prevailing move.";
    case "magnet":
      return `Estimated dealer hedging behaviour: large positioning at this strike may encourage price pinning as expiration approaches. Net gamma here is currently ${pos ? "positive" : "negative"}, so pinning pressure is ${pos ? "more likely while that stays positive" : "less reliable — negative gamma can push price away instead of pinning it"}.`;
    default:
      return pos
        ? "Estimated dealer hedging behaviour: with positive net gamma here, dealer hedging may suppress volatility by selling strength and buying weakness around this strike."
        : "Estimated dealer hedging behaviour: with negative net gamma here, dealer hedging may amplify movement by buying as price rises and selling as price falls around this strike.";
  }
}

function classifyChange(
  deltaTotalOI: number | null,
  prevTotal: number | null,
  currTotal: number,
): { status: ChangeStatus; note: string } {
  if (deltaTotalOI == null || prevTotal == null) {
    return {
      status: "NO DATA",
      note: "No stored snapshot covers this strike yet, so change over time cannot be measured.",
    };
  }
  if (prevTotal === 0 && currTotal > 0) {
    return { status: "NEW", note: "This strike carried no recorded open interest in the previous snapshot." };
  }
  if (currTotal === 0 && prevTotal > 0) {
    return { status: "REMOVED", note: "Open interest recorded previously at this strike is no longer present." };
  }
  const pct = safeDiv(Math.abs(deltaTotalOI), prevTotal);
  if (pct < 0.05) {
    return { status: "STABLE", note: "Open interest at this strike is essentially unchanged versus the previous snapshot." };
  }
  return deltaTotalOI > 0
    ? { status: "STRENGTHENING", note: "Open interest at this strike grew versus the previous snapshot — the level is being reinforced." }
    : { status: "WEAKENING", note: "Open interest at this strike shrank versus the previous snapshot — the level is being unwound." };
}

export function buildCrossConfirmation(args: {
  symbol: string;
  strike: number | null;
  counterpartSymbol: string;
  counterpartStrike: number | null;
  /** SPX / SPY ratio. Converts SPY-scale ↔ SPX-scale. */
  ratio: number | null;
}): CrossConfirmation {
  const { symbol, strike, counterpartSymbol, counterpartStrike, ratio } = args;
  const base: CrossConfirmation = {
    available: false,
    counterpartSymbol,
    counterpartStrike,
    equivalent: null,
    diff: null,
    diffPct: null,
    status: "UNAVAILABLE",
    explanation: `No comparable ${counterpartSymbol} level is available, so cross-market confirmation cannot be evaluated.`,
  };
  if (strike == null || counterpartStrike == null || !ratio || !isFinite(ratio)) return base;

  // Convert the counterpart into THIS level's price scale.
  const equivalent =
    symbol === "SPX" ? counterpartStrike * ratio : counterpartStrike / ratio;
  const diff = equivalent - strike;
  const diffPct = (Math.abs(diff) / strike) * 100;
  const status: CrossConfirmation["status"] =
    diffPct <= 0.1 ? "STRONG" : diffPct <= 0.3 ? "MODERATE" : "WEAK / DIVERGENT";
  const explanation =
    status === "STRONG"
      ? `${counterpartSymbol} points at the same area (${equivalent.toFixed(2)} in ${symbol} terms, ${diffPct.toFixed(2)}% away). Both chains agree, which raises confidence in the level.`
      : status === "MODERATE"
        ? `${counterpartSymbol} maps to ${equivalent.toFixed(2)} in ${symbol} terms — close but not aligned (${diffPct.toFixed(2)}% apart). Partial confirmation only.`
        : `${counterpartSymbol} maps to ${equivalent.toFixed(2)} in ${symbol} terms, ${diffPct.toFixed(2)}% away from this level. The two chains disagree, usually because positioning is concentrated in different expirations or strike ladders — treat the level with lower confidence.`;
  return { available: true, counterpartSymbol, counterpartStrike, equivalent, diff, diffPct, status, explanation };
}

export function buildLevelDetail(args: {
  symbol: string;
  type: LevelType;
  strike: number | null;
  chain: OptionsData;
  gex: GexStructure;
  spot: number | null;
  /** Active window fraction (0.02 = ±2%) or null for full chain. */
  windowPct: number | null;
  /** Prior snapshot strikes for the same symbol, keyed by strike. */
  prior: Map<number, SnapStrike> | null;
  confirmation: CrossConfirmation;
}): LevelDetail | null {
  const { symbol, type, strike, chain, gex, spot, windowPct, prior, confirmation } = args;
  const label = LEVEL_LABEL[type];
  if (strike == null || !isFinite(strike)) return null;

  const windowRows =
    windowPct == null || spot == null
      ? gex.rows
      : gex.rows.filter((r) => Math.abs(r.strike - spot) <= spot * windowPct);
  const scopeRows = windowRows.length ? windowRows : gex.rows;
  const windowLabel =
    windowPct == null
      ? "across the full loaded chain"
      : `within the active ±${(windowPct * 100).toFixed(0)}% window around spot`;

  const gexRow: GexRow | null = nearestRow(scopeRows, strike) ?? nearestRow(gex.rows, strike);
  const chainRow = nearestRow(chain.strikes, strike);

  const callOI = gexRow?.callOI ?? chainRow?.callOI ?? 0;
  const putOI = gexRow?.putOI ?? chainRow?.putOI ?? 0;
  const totalOI = callOI + putOI;
  const callVol = chainRow?.callVol ?? 0;
  const putVol = chainRow?.putVol ?? 0;
  const totalVol = callVol + putVol;

  const callGEX = gexRow?.callGEX ?? 0;
  const putGEX = gexRow?.putGEX ?? 0;
  const netGEX = gexRow?.netGEX ?? 0;
  const positiveGEX = Math.max(callGEX, 0) + Math.max(putGEX, 0);
  const negativeGEX = Math.min(callGEX, 0) + Math.min(putGEX, 0);

  // ---- Positioning change vs previous stored snapshot ----
  const prevRow = prior?.get(strike) ?? null;
  const prevCallOI = prevRow ? prevRow.co : null;
  const prevPutOI = prevRow ? prevRow.po : null;
  const prevTotal = prevRow ? prevRow.co + prevRow.po : null;
  const deltaCallOI = prevCallOI == null ? null : callOI - prevCallOI;
  const deltaPutOI = prevPutOI == null ? null : putOI - prevPutOI;
  const deltaTotalOI = prevTotal == null ? null : totalOI - prevTotal;
  const prevNetGEX = prevRow ? prevRow.ng : null;
  const deltaNetGEX = prevNetGEX == null ? null : netGEX - prevNetGEX;
  const { status: changeStatus, note: changeNote } = classifyChange(deltaTotalOI, prevTotal, totalOI);

  // ---- Strength score, normalised against the currently loaded chain ----
  const maxTotalOI = Math.max(...scopeRows.map((r) => r.callOI + r.putOI), 1);
  const maxAbsGex = Math.max(...scopeRows.map((r) => Math.abs(r.netGEX)), 1);
  const maxVol = Math.max(
    ...chain.strikes.map((s) => (s.callVol ?? 0) + (s.putVol ?? 0)),
    1,
  );
  const maxAbsOIChange = prior
    ? Math.max(
        ...scopeRows.map((r) => {
          const p = prior.get(r.strike);
          return p ? Math.abs(r.callOI + r.putOI - (p.co + p.po)) : 0;
        }),
        1,
      )
    : 1;

  const fOI = Math.round(safeDiv(totalOI, maxTotalOI) * 30);
  const fGex = Math.round(safeDiv(Math.abs(netGEX), maxAbsGex) * 20);
  const fVol = Math.round(safeDiv(totalVol, maxVol) * 15);
  const fChange = prior && deltaTotalOI != null
    ? Math.round(safeDiv(Math.abs(deltaTotalOI), maxAbsOIChange) * 15)
    : 0;
  const distPct = spot ? Math.abs(strike - spot) / spot : 1;
  const fDist = Math.round(Math.max(0, 1 - distPct / 0.03) * 10);
  const fConfirm =
    confirmation.status === "STRONG" ? 10 : confirmation.status === "MODERATE" ? 6 : confirmation.status === "WEAK / DIVERGENT" ? 2 : 0;

  const strength = Math.max(0, Math.min(100, fOI + fGex + fVol + fChange + fDist + fConfirm));
  const strengthFactors: StrengthFactor[] = [
    {
      label: "OI concentration",
      points: fOI,
      max: 30,
      detail: `${Math.round(totalOI).toLocaleString()} total OI vs ${Math.round(maxTotalOI).toLocaleString()} at the heaviest strike in scope.`,
    },
    {
      label: "Net GEX magnitude",
      points: fGex,
      max: 20,
      detail: `|net GEX| here is ${(safeDiv(Math.abs(netGEX), maxAbsGex) * 100).toFixed(0)}% of the largest in scope.`,
    },
    {
      label: "Today's volume",
      points: fVol,
      max: 15,
      detail: `${Math.round(totalVol).toLocaleString()} contracts traded vs ${Math.round(maxVol).toLocaleString()} at the busiest strike.`,
    },
    {
      label: "OI change",
      points: fChange,
      max: 15,
      detail: prior
        ? `${deltaTotalOI == null ? "no matching strike in the previous snapshot" : `${deltaTotalOI >= 0 ? "+" : ""}${Math.round(deltaTotalOI).toLocaleString()} OI vs previous snapshot`}.`
        : "No stored snapshot to compare against yet — scores 0 until history exists.",
    },
    {
      label: "Distance from spot",
      points: fDist,
      max: 10,
      detail: `${(distPct * 100).toFixed(2)}% away from spot (levels inside ±3% score higher).`,
    },
    {
      label: "SPX/SPY confirmation",
      points: fConfirm,
      max: 10,
      detail: confirmation.explanation,
    },
  ];

  // ---- Contract-level activity behind the level (±3 strikes) ----
  const sortedStrikes = chain.strikes.map((s) => s.strike).sort((a, b) => a - b);
  const idx = sortedStrikes.findIndex((s) => s === (chainRow?.strike ?? strike));
  const lo = idx >= 0 ? sortedStrikes[Math.max(0, idx - 3)] : strike;
  const hi = idx >= 0 ? sortedStrikes[Math.min(sortedStrikes.length - 1, idx + 3)] : strike;
  const gexByStrike = new Map(gex.rows.map((r) => [r.strike, r]));
  const contracts: ContractRow[] = [];
  for (const s of chain.strikes) {
    if (s.strike < lo || s.strike > hi) continue;
    const g = gexByStrike.get(s.strike);
    const push = (side: "CALL" | "PUT") => {
      const vol = (side === "CALL" ? s.callVol : s.putVol) ?? 0;
      const oi = (side === "CALL" ? s.callOI : s.putOI) ?? 0;
      const mid = (side === "CALL" ? s.callMid : s.putMid) ?? null;
      if (!vol && !oi) return;
      contracts.push({
        symbol,
        strike: s.strike,
        side,
        expiration: chain.expiration,
        volume: vol,
        oi,
        mid: mid && mid > 0 ? mid : null,
        bid: null,
        ask: null,
        notional: mid && mid > 0 ? vol * mid * 100 : null,
        gex: (side === "CALL" ? g?.callGEX : g?.putGEX) ?? 0,
        volOI: oi > 0 ? vol / oi : null,
        offset: s.strike - strike,
      });
    };
    push("CALL");
    push("PUT");
  }
  contracts.sort((a, b) => Math.abs(b.oi) - Math.abs(a.oi));

  return {
    symbol,
    type,
    typeLabel: label,
    strike,
    spot,
    distance: spot == null ? null : strike - spot,
    distancePct: spot ? ((strike - spot) / spot) * 100 : null,
    expiration: chain.expiration,
    chainExpirations: chain.expirations?.length ?? 0,
    callOI,
    putOI,
    totalOI,
    callVol,
    putVol,
    totalVol,
    volOIRatio: totalOI > 0 ? totalVol / totalOI : null,
    netGEX,
    positiveGEX,
    negativeGEX,
    prevCallOI,
    prevPutOI,
    deltaCallOI,
    deltaPutOI,
    deltaTotalOI,
    prevNetGEX,
    deltaNetGEX,
    changeStatus,
    changeNote,
    strength,
    strengthLabel: strengthLabelFor(strength),
    strengthFactors,
    why: whyText(type, symbol, strike, windowLabel),
    dealerBehavior: dealerText(type, netGEX),
    contracts,
    // The CBOE delayed-quote and Yahoo chain feeds are contract-aggregate
    // snapshots. Neither publishes time & sales, so per-order rows do not exist.
    tradeLevelDataAvailable: false,
    confirmation,
  };
}
