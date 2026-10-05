// AUTO INTRADAY WALL ENGINE
//
// Answers exactly one question: "what options levels matter to SPY/SPX
// intraday right now?" There is no expiration selector — the engine picks the
// 0–5 DTE window automatically and weights nearer expirations more heavily.
//
// Pipeline (per instrument, chains NEVER mixed, contracts NEVER duplicated):
//
//   contracts (strike × expiration × side)
//     ↓ drop contracts with no valid open interest (missing != zero)
//     ↓ signed contract GEX:  callGEX = +γc·OIc·100·S   putGEX = −γp·OIp·100·S
//     ↓ multiply by expiration weight w(DTE) = exp(−DTE / 2)
//     ↓ aggregate by strike
//   WEIGHTED STRIKE TABLE → fed to level-engine's scoring

import type { GexRow } from "@/lib/gex-engine";
import { bsGamma, getSafeIV } from "@/lib/gex-engine";
import type { IntradayChain } from "@/lib/intraday-chain.functions";

/** 0-5 DTE only. Anything further out cannot dominate an intraday wall. */
export const MAX_DTE = 5;

/** Smooth exponential time decay. 0DTE=1.00, 1=0.61, 2=0.37, 3=0.22, 4=0.14, 5=0.08 */
export const expirationWeight = (dte: number) => Math.exp(-Math.max(0, dte) / 2);

export const WEIGHT_FORMULA =
  "Expiration weight w(DTE) = exp(−DTE / 2) → 0DTE 1.00, 1DTE 0.61, 2DTE 0.37, 3DTE 0.22, 4DTE 0.14, 5DTE 0.08. Every contract's signed GEX and open interest is multiplied by w before being aggregated by strike.";

export const RANGE_FORMULA =
  "Strike window = max(1.0%, min(4.0%, 2 × ATM expected 1-day move)) around the freshest spot, where the expected move uses the nearest expiration's ATM implied volatility (σ·√(1/252)). Strikes outside the window are excluded from every intraday calculation.";

export function dteFromIso(expIso: string, now = new Date()): number {
  const todayCt = new Date(now.toLocaleString("en-US", { timeZone: "America/Chicago" }));
  const today = Date.UTC(todayCt.getFullYear(), todayCt.getMonth(), todayCt.getDate());
  const [y, m, d] = expIso.split("-").map(Number);
  const exp = Date.UTC(y, (m ?? 1) - 1, d ?? 1);
  return Math.round((exp - today) / 86_400_000);
}

export type PerExpStrike = {
  expiration: string;
  dte: number;
  weight: number;
  callGEX: number;
  putGEX: number;
  netGEX: number;
  callOI: number | null;
  putOI: number | null;
};

export type IntradayRow = GexRow & {
  /** Weighted open interest (used for wall ranking). */
  wCallOI: number;
  wPutOI: number;
  /** Raw, unweighted OI summed across included expirations. */
  rawCallOI: number;
  rawPutOI: number;
  perExp: PerExpStrike[];
};

export type IntradayAggregate = {
  spot: number;
  rows: IntradayRow[];
  inWindow: IntradayRow[];
  windowPct: number;
  expirations: { expiration: string; dte: number; weight: number; oiAsOf: string | null; oiCarried: boolean; marketAsOf: string | null; strikes: number; missingOI: number }[];
  contracts: number;
  excludedNoOI: number;
  excludedOutOfRange: number;
  oiAsOf: string | null;
  oiCarried: boolean;
  marketAsOf: string | null;
  atmIV: number | null;
  expectedMovePct: number | null;
  gammaFlip: { strike: number | null; note: string | null; reliable: boolean; lo: number; hi: number };
  quality: { level: "HIGH" | "MEDIUM" | "LOW"; score: number; reasons: string[] };
};

const gammaOf = (g: number, iv: number, S: number, K: number, T: number, exp: string) =>
  g && isFinite(g) && g > 0 ? g : bsGamma(S, K, T, getSafeIV(iv, exp));

const yearsTo = (dte: number) => Math.max(dte / 365, 1 / 365 / 8);

/**
 * Aggregate 0–5 DTE chains of ONE instrument into the weighted intraday table.
 * `spot` must be the freshest underlying price (never carried forward).
 */
export function aggregateIntraday(args: { chains: IntradayChain[]; spot: number }): IntradayAggregate {
  const { chains } = args;
  const spot = args.spot;

  // ── ATM implied volatility from the nearest expiration → expected move window.
  let atmIV: number | null = null;
  const nearest = [...chains].sort((a, b) => dteFromIso(a.expiration) - dteFromIso(b.expiration))[0];
  if (nearest && spot > 0) {
    const atm = [...nearest.strikes].sort(
      (a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot),
    )[0];
    const ivs = [atm?.callIV ?? 0, atm?.putIV ?? 0].filter((v) => v > 0);
    if (ivs.length) atmIV = ivs.reduce((a, b) => a + b, 0) / ivs.length;
  }
  // Premarket guard: Yahoo IV collapses to ~0 overnight, which would shrink
  // the window to the 1% minimum. Floor ATM IV at 0.12; default window 2%.
  const safeATM_IV = atmIV != null ? Math.max(atmIV, 0.12) : null;
  const expectedMovePct = safeATM_IV != null ? safeATM_IV * Math.sqrt(1 / 252) : null;
  const windowPct =
    expectedMovePct != null ? Math.max(0.01, Math.min(0.04, 2 * expectedMovePct)) : 0.02;

  const byStrike = new Map<number, IntradayRow>();
  let contracts = 0;
  let excludedNoOI = 0;
  const expMeta: IntradayAggregate["expirations"] = [];

  for (const ch of chains) {
    const dte = dteFromIso(ch.expiration);
    if (dte < 0 || dte > MAX_DTE) continue;
    const w = expirationWeight(dte);
    const T = yearsTo(dte);
    expMeta.push({
      expiration: ch.expiration,
      dte,
      weight: +w.toFixed(3),
      oiAsOf: ch.oiAsOf,
      oiCarried: ch.oiCarried,
      marketAsOf: ch.marketAsOf,
      strikes: ch.strikes.length,
      missingOI: ch.missingOI,
    });

    for (const s of ch.strikes) {
      contracts += 2;
      const cOI = s.callOI;
      const pOI = s.putOI;
      if (cOI == null) excludedNoOI++;
      if (pOI == null) excludedNoOI++;
      if (cOI == null && pOI == null) continue;

      const cg = gammaOf(s.callGamma, s.callIV, spot, s.strike, T, ch.expiration);
      const pg = gammaOf(s.putGamma, s.putIV, spot, s.strike, T, ch.expiration);
      const callGEX = cOI != null ? cg * cOI * 100 * spot : 0;
      const putGEX = pOI != null ? -1 * pg * pOI * 100 * spot : 0;

      let row = byStrike.get(s.strike);
      if (!row) {
        row = {
          strike: s.strike,
          callOI: 0, putOI: 0,
          callGamma: 0, putGamma: 0,
          callGEX: 0, putGEX: 0, netGEX: 0,
          source: "real",
          wCallOI: 0, wPutOI: 0, rawCallOI: 0, rawPutOI: 0,
          perExp: [],
        };
        byStrike.set(s.strike, row);
      }
      row.callGEX += callGEX * w;
      row.putGEX += putGEX * w;
      row.netGEX = row.callGEX + row.putGEX;
      row.wCallOI += (cOI ?? 0) * w;
      row.wPutOI += (pOI ?? 0) * w;
      row.rawCallOI += cOI ?? 0;
      row.rawPutOI += pOI ?? 0;
      row.callGamma = Math.max(row.callGamma, cg);
      row.putGamma = Math.max(row.putGamma, pg);
      row.perExp.push({
        expiration: ch.expiration,
        dte,
        weight: +w.toFixed(3),
        callGEX,
        putGEX,
        netGEX: callGEX + putGEX,
        callOI: cOI,
        putOI: pOI,
      });
    }
  }

  // Expose weighted OI as the row's OI so downstream wall scoring ranks on
  // intraday-relevant positioning rather than raw far-dated open interest.
  const rows = [...byStrike.values()]
    .map((r) => {
      r.callOI = Math.round(r.wCallOI);
      r.putOI = Math.round(r.wPutOI);
      return r;
    })
    .sort((a, b) => a.strike - b.strike);

  const inWindow = rows.filter((r) => Math.abs(r.strike - spot) <= spot * windowPct);
  const excludedOutOfRange = rows.length - inWindow.length;

  // OI provenance: oldest OI timestamp in play, carried if any chain carried.
  const oiTimes = expMeta.map((e) => e.oiAsOf).filter(Boolean) as string[];
  const oiAsOf = oiTimes.length ? oiTimes.sort()[0] : null;
  const oiCarried = expMeta.some((e) => e.oiCarried);
  const mktTimes = expMeta.map((e) => e.marketAsOf).filter(Boolean) as string[];
  const marketAsOf = mktTimes.length ? mktTimes.sort().slice(-1)[0] : null;

  const gammaFlip = computeIntradayFlip(chains, spot, windowPct);

  return {
    spot,
    rows,
    inWindow,
    windowPct,
    expirations: expMeta.sort((a, b) => a.dte - b.dte),
    contracts,
    excludedNoOI,
    excludedOutOfRange,
    oiAsOf,
    oiCarried,
    marketAsOf,
    atmIV,
    expectedMovePct,
    gammaFlip,
    quality: dataQuality({ expMeta, inWindow: inWindow.length, contracts, excludedNoOI, oiAsOf, marketAsOf }),
  };
}

/** Weighted aggregate dealer-gamma zero crossing across the intraday window. */
function computeIntradayFlip(
  chains: IntradayChain[],
  spot: number,
  windowPct: number,
): IntradayAggregate["gammaFlip"] {
  const rangePct = Math.max(windowPct * 2, 0.03);
  const lo = spot * (1 - rangePct);
  const hi = spot * (1 + rangePct);
  if (!spot) return { strike: null, note: "No spot price available.", reliable: false, lo, hi };

  const legs: { K: number; T: number; w: number; cOI: number; pOI: number; cIV: number; pIV: number; exp: string }[] = [];
  for (const ch of chains) {
    const dte = dteFromIso(ch.expiration);
    if (dte < 0 || dte > MAX_DTE) continue;
    const w = expirationWeight(dte);
    const T = yearsTo(dte);
    for (const s of ch.strikes) {
      if (Math.abs(s.strike - spot) > spot * rangePct * 1.5) continue;
      legs.push({
        K: s.strike, T, w,
        cOI: s.callOI ?? 0, pOI: s.putOI ?? 0,
        cIV: s.callIV, pIV: s.putIV,
        exp: ch.expiration,
      });
    }
  }
  if (!legs.length) {
    return { strike: null, note: "No usable contracts to rebuild the gamma curve.", reliable: false, lo, hi };
  }

  const steps = 120;
  const curve: { price: number; g: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const S = lo + ((hi - lo) * i) / steps;
    let total = 0;
    for (const l of legs) {
      if (l.cOI > 0) total += bsGamma(S, l.K, l.T, getSafeIV(l.cIV, l.exp)) * l.cOI * 100 * S * l.w;
      if (l.pOI > 0) total -= bsGamma(S, l.K, l.T, getSafeIV(l.pIV, l.exp)) * l.pOI * 100 * S * l.w;
    }
    curve.push({ price: S, g: total });
  }

  const crossings: number[] = [];
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1], b = curve[i];
    if ((a.g < 0 && b.g > 0) || (a.g > 0 && b.g < 0)) {
      const t = -a.g / (b.g - a.g);
      crossings.push(+(a.price + t * (b.price - a.price)).toFixed(2));
    }
  }
  if (!crossings.length) {
    return {
      strike: null,
      note: `Weighted intraday gamma never changes sign between ${lo.toFixed(2)} and ${hi.toFixed(2)}, so no gamma flip is shown.`,
      reliable: false,
      lo, hi,
    };
  }
  const chosen = crossings.reduce((b, c) => (Math.abs(c - spot) < Math.abs(b - spot) ? c : b));
  const edge = chosen <= lo + (hi - lo) * 0.02 || chosen >= hi - (hi - lo) * 0.02;
  return {
    strike: edge ? null : chosen,
    note: edge
      ? `Crossing at ${chosen.toFixed(2)} sits at the edge of the scanned range (${lo.toFixed(2)}–${hi.toFixed(2)}) and is treated as unreliable.`
      : null,
    reliable: !edge,
    lo, hi,
  };
}

function dataQuality(a: {
  expMeta: IntradayAggregate["expirations"];
  inWindow: number;
  contracts: number;
  excludedNoOI: number;
  oiAsOf: string | null;
  marketAsOf: string | null;
}): IntradayAggregate["quality"] {
  const reasons: string[] = [];
  if (!a.expMeta.length || !a.contracts) {
    return { level: "LOW", score: 0, reasons: ["No near-term expirations loaded."] };
  }
  let score = 100;

  const oiCoverage = 1 - a.excludedNoOI / a.contracts;
  reasons.push(`Valid OI coverage: ${(oiCoverage * 100).toFixed(0)}% of ${a.contracts} contracts.`);
  if (oiCoverage < 0.5) score -= 40;
  else if (oiCoverage < 0.8) score -= 15;

  const withOI = a.expMeta.filter((e) => e.missingOI < e.strikes * 2).length;
  reasons.push(`Expirations loaded: ${a.expMeta.length} (${withOI} with open interest).`);
  if (withOI === 0) score -= 40;
  else if (withOI < a.expMeta.length) score -= 10;
  if (a.expMeta.length < 2) score -= 15;

  reasons.push(`Strikes inside the calculation window: ${a.inWindow}.`);
  if (a.inWindow < 6) score -= 30;
  else if (a.inWindow < 12) score -= 10;

  const carried = a.expMeta.filter((e) => e.oiCarried);
  if (carried.length) {
    const ageH = a.oiAsOf ? (Date.now() - new Date(a.oiAsOf).getTime()) / 3_600_000 : null;
    reasons.push(
      `Open interest carried forward for ${carried.length} expiration(s)${ageH != null ? `, ${ageH.toFixed(1)}h old` : ""} — OI is published periodically and is not a live field.`,
    );
    score -= ageH != null && ageH > 30 ? 20 : 10;
  }

  const qAge = a.marketAsOf ? (Date.now() - new Date(a.marketAsOf).getTime()) / 60_000 : null;
  if (qAge == null) {
    reasons.push("No market-data timestamp reported.");
    score -= 10;
  } else {
    reasons.push(`Market data ${Math.round(qAge)} min old.`);
    if (qAge > 30) score -= 15;
    else if (qAge > 15) score -= 5;
  }

  const level = score >= 80 ? "HIGH" : score >= 55 ? "MEDIUM" : "LOW";
  return { level, score: Math.max(0, Math.round(score)), reasons };
}
