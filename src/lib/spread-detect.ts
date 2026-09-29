// Probable credit-spread structure detection. OI/volume cannot reveal trade
// direction, so every output is an INFERENCE labelled with a confidence.

import type { SpreadChain, SpreadStrike } from "@/lib/spread-chain.functions";
import { dteFromIso } from "@/lib/intraday-walls";

export type Conf = "HIGH" | "MEDIUM" | "LOW";
export type SpreadType = "Bear Call Credit Spread" | "Bull Put Credit Spread" | "Short Iron Condor";

export type Leg = { strike: number; oi: number | null; dOI: number | null; vol: number; prevVol: number | null; mid: number; gex: number; prevGex: number | null };

export type Structure = {
  id: string;
  type: SpreadType;
  side: "C" | "P" | "IC";
  expiration: string;
  dte: number;
  short: Leg;
  long: Leg;
  width: number;
  credit: number | null;
  conf: Conf;
  score: number;
  basis: "OI change" | "Volume";
  why: string;
  implication: string;
  wings?: { call: Structure; put: Structure };
};

const rank: Record<Conf, number> = { HIGH: 3, MEDIUM: 2, LOW: 1 };
export const minConf = (a: Conf, b: Conf): Conf => (rank[a] <= rank[b] ? a : b);

function legOf(s: SpreadStrike, side: "C" | "P", spot: number): Leg {
  const oi = side === "C" ? s.callOI : s.putOI;
  const prev = side === "C" ? s.prevCallOI : s.prevPutOI;
  const g = side === "C" ? s.callGamma : s.putGamma;
  return {
    strike: s.strike,
    oi,
    dOI: oi != null && prev != null ? oi - prev : null,
    vol: side === "C" ? s.callVol : s.putVol,
    prevVol: side === "C" ? s.prevCallVol : s.prevPutVol,
    prevGex: side === "C" ? s.prevCallGex : s.prevPutGex,
    mid: side === "C" ? s.callMid : s.putMid,
    gex: (oi ?? 0) * g * 100 * spot * (side === "C" ? 1 : -1),
  };
}

function detectSide(ch: SpreadChain, spot: number, side: "C" | "P"): Structure[] {
  const dte = dteFromIso(ch.expiration);
  const win = spot * 0.04;
  const legs = ch.strikes
    .filter((s) => Math.abs(s.strike - spot) <= win)
    .map((s) => legOf(s, side, spot))
    .sort((a, b) => a.strike - b.strike);
  const useOI = legs.some((l) => l.dOI != null);
  const act = (l: Leg) => (useOI ? Math.max(0, l.dOI ?? 0) : l.vol);
  const acts = legs.map(act).filter((v) => v > 0).sort((a, b) => a - b);
  if (acts.length < 4) return [];
  const p60 = acts[Math.floor(acts.length * 0.6)];
  const p85 = acts[Math.floor(acts.length * 0.85)];
  const out: Structure[] = [];

  for (let i = 0; i < legs.length; i++) {
    const sh = legs[i];
    // short leg must be OTM: calls above spot, puts below spot
    if (side === "C" ? sh.strike <= spot : sh.strike >= spot) continue;
    const a = act(sh);
    if (a < p85) continue;
    let best: { l: Leg; ratio: number; score: number } | null = null;
    for (let j = 1; j <= 4; j++) {
      const l = legs[side === "C" ? i + j : i - j];
      if (!l) break;
      const b = act(l);
      if (b < p60 || b <= 0) continue;
      const ratio = b / a;
      if (ratio < 0.4 || ratio > 2.5) continue;
      const compat = 1 - Math.min(1, Math.abs(Math.log(ratio)) / Math.log(2.5));
      const score = compat * 0.6 + (1 / j) * 0.4;
      if (!best || score > best.score) best = { l, ratio, score };
    }
    if (!best) continue;
    const lg = best.l;
    const width = Math.abs(lg.strike - sh.strike);
    const tight = best.ratio >= 0.7 && best.ratio <= 1.45;
    const bothStrong = act(lg) >= p85;
    // Size/ratio alone cannot justify high confidence: require independent same-day volume on BOTH legs.
    const volumeCorroborated = sh.vol > 0 && lg.vol > 0 && Math.min(sh.vol, lg.vol) / Math.max(sh.vol, lg.vol) >= 0.4;
    let conf: Conf = useOI ? (tight && bothStrong && volumeCorroborated ? "HIGH" : tight || bothStrong ? "MEDIUM" : "LOW") : tight && bothStrong ? "MEDIUM" : "LOW";
    const credit = sh.mid > 0 && lg.mid > 0 && sh.mid > lg.mid ? +(sh.mid - lg.mid).toFixed(2) : null;
    if (conf === "HIGH" && credit == null) conf = "MEDIUM";
    const S = side === "C" ? "C" : "P";
    const metric = useOI ? "new open interest" : "volume";
    const k = (n: number) => (ch.inst === "SPX" ? n.toFixed(0) : String(n));
    out.push({
      id: `${ch.expiration}-${S}-${sh.strike}-${lg.strike}`,
      type: side === "C" ? "Bear Call Credit Spread" : "Bull Put Credit Spread",
      side,
      expiration: ch.expiration,
      dte,
      short: sh,
      long: lg,
      width,
      credit,
      conf,
      score: best.score * (a / (acts[acts.length - 1] || 1)) * rank[conf],
      basis: useOI ? "OI change" : "Volume",
      why: `Large same-expiration ${side === "C" ? "call" : "put"} ${metric} at ${k(sh.strike)}${S} with matching ${metric} at ${k(lg.strike)}${S} (size ratio ${best.ratio.toFixed(2)}), consistent with a possible $${width}-wide ${side === "C" ? "bear call" : "bull put"} spread.${useOI ? "" : " No prior-day OI snapshot yet — based on volume only."}`,
      implication: `Possible ${side === "C" ? "upside" : "downside"} boundary near ${k(sh.strike)}`,
    });
  }
  // keep best pairing per short strike and top 3
  const byShort = new Map<number, Structure>();
  for (const s of out) {
    const e = byShort.get(s.short.strike);
    if (!e || s.score > e.score) byShort.set(s.short.strike, s);
  }
  return [...byShort.values()].sort((a, b) => b.score - a.score).slice(0, 3);
}

export type SpreadAnalysis = {
  structures: Structure[];
  upside: { strike: number; count: number; conf: Conf } | null;
  downside: { strike: number; count: number; conf: Conf } | null;
  strongest: Structure | null;
  shift: string[];
  hasOIChange: boolean;
};

export function analyzeSpreads(chains: SpreadChain[], spot: number, inst: "SPY" | "SPX"): SpreadAnalysis {
  const structures: Structure[] = [];
  let hasOIChange = false;
  const shift: string[] = [];
  const k = (n: number) => (inst === "SPX" ? n.toFixed(0) : String(n));

  for (const ch of [...chains].sort((a, b) => a.expiration.localeCompare(b.expiration))) {
    if (ch.strikes.some((s) => s.prevCallOI != null)) hasOIChange = true;
    const calls = detectSide(ch, spot, "C");
    const puts = detectSide(ch, spot, "P");
    structures.push(...calls, ...puts);
    const c = calls[0], p = puts[0];
    if (c && p && c.conf !== "LOW" && p.conf !== "LOW") {
      const conf = minConf(c.conf, p.conf);
      structures.push({
        ...c,
        id: `${ch.expiration}-IC`,
        type: "Short Iron Condor",
        side: "IC",
        conf,
        score: c.score + p.score,
        credit: c.credit != null && p.credit != null ? +(c.credit + p.credit).toFixed(2) : null,
        width: Math.max(c.width, p.width),
        why: `Probable bull put (${k(p.short.strike)}/${k(p.long.strike)}P) and bear call (${k(c.short.strike)}/${k(c.long.strike)}C) patterns in the same expiration.`,
        implication: `Possible institutional range: ${k(p.short.strike)}–${k(c.short.strike)}`,
        wings: { call: c, put: p },
      });
    }

    // Boundary migration: prior-day largest OTM OI cluster vs today's strongest short strike.
    if (ch === chains.find((x) => x.strikes.some((s) => s.prevCallOI != null))) {
      const prevMax = (side: "C" | "P") => {
        let best: SpreadStrike | null = null;
        for (const s of ch.strikes) {
          if (side === "C" ? s.strike <= spot : s.strike >= spot) continue;
          if (Math.abs(s.strike - spot) > spot * 0.04) continue;
          const v = side === "C" ? s.prevCallOI : s.prevPutOI;
          const bv = best ? (side === "C" ? best.prevCallOI : best.prevPutOI) : -1;
          if (v != null && v > (bv ?? -1)) best = s;
        }
        return best?.strike ?? null;
      };
      const pc = prevMax("C"), pp = prevMax("P");
      if (c && pc != null && pc !== c.short.strike)
        shift.push(`Upside positioning appears to be shifting ${k(pc)} → ${k(c.short.strike)} (${ch.expiration}).`);
      if (p && pp != null && pp !== p.short.strike)
        shift.push(`Downside positioning appears to be shifting ${k(pp)} → ${k(p.short.strike)} (${ch.expiration}).`);
    }
  }

  const boundary = (side: "C" | "P") => {
    const m = new Map<number, { count: number; score: number; conf: Conf }>();
    for (const s of structures) {
      if (s.side !== side) continue;
      const e = m.get(s.short.strike) ?? { count: 0, score: 0, conf: "LOW" as Conf };
      e.count++;
      e.score += s.score;
      if (rank[s.conf] > rank[e.conf]) e.conf = s.conf;
      m.set(s.short.strike, e);
    }
    let best: { strike: number; count: number; conf: Conf; score: number } | null = null;
    for (const [strike, e] of m) {
      const sc = e.score * (1 + 0.5 * (e.count - 1)); // clustering boosts significance
      if (!best || sc > best.score) best = { strike, count: e.count, conf: e.conf, score: sc };
    }
    return best ? { strike: best.strike, count: best.count, conf: best.conf } : null;
  };

  const sorted = structures.sort((a, b) => rank[b.conf] - rank[a.conf] || b.score - a.score);
  return {
    structures: sorted,
    upside: boundary("C"),
    downside: boundary("P"),
    strongest: sorted[0] ?? null,
    shift,
    hasOIChange,
  };
}
