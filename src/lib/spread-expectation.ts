import type { SpreadChain } from "@/lib/spread-chain.functions";
import type { Conf, SpreadAnalysis, Structure } from "@/lib/spread-detect";

export type Boundary = { strike: number; count: number; conf: Conf; structures: Structure[] };
export type Expectation = {
  downside: Boundary | null;
  upside: Boundary | null;
  magnet: { strike: number; oi: number; volume: number; expirations: number } | null;
  downTarget: number | null;
  upTarget: number | null;
  bias: "BULLISH" | "SLIGHTLY BULLISH" | "NEUTRAL" | "SLIGHTLY BEARISH" | "BEARISH" | "NO CLEAR INSTITUTIONAL EXPECTATION";
  confidence: Conf;
  clear: boolean;
};

/** Independent of spread pairing: a two-sided OI concentration INSIDE the inferred range. */
export function interpretSpreads(a: SpreadAnalysis, chains: SpreadChain[], spot: number): Expectation {
  const boundary = (side: "C" | "P", strike: number | undefined): Boundary | null => {
    if (strike == null) return null;
    const structures = a.structures.filter((s) => s.side === side && s.short.strike === strike);
    if (!structures.length) return null;
    return { strike, count: structures.length, conf: structures[0].conf, structures };
  };
  const upside = boundary("C", a.upside?.strike);
  const downside = boundary("P", a.downside?.strike);
  const clear = !!(upside && downside && downside.strike < spot && spot < upside.strike && downside.strike < upside.strike);
  const confidence: Conf = !clear ? "LOW" : !a.hasOIChange ? "MEDIUM" :
    upside?.conf === "HIGH" && downside?.conf === "HIGH" && (upside.count > 1 || downside.count > 1) ? "HIGH" :
    upside?.conf !== "LOW" && downside?.conf !== "LOW" ? "MEDIUM" : "LOW";

  const candidates = new Map<number, { oi: number; volume: number; expirations: Set<string>; call: number; put: number }>();
  if (clear && upside && downside) for (const ch of chains) for (const s of ch.strikes) {
    if (s.strike <= downside.strike || s.strike >= upside.strike || s.callOI == null || s.putOI == null) continue;
    const v = candidates.get(s.strike) ?? { oi: 0, volume: 0, expirations: new Set<string>(), call: 0, put: 0 };
    v.call += s.callOI;
    v.put += s.putOI;
    v.oi += s.callOI + s.putOI;
    v.volume += s.callVol + s.putVol;
    v.expirations.add(ch.expiration);
    candidates.set(s.strike, v);
  }
  const ordered = [...candidates].filter(([, v]) => v.call > 0 && v.put > 0)
    .sort((x, y) => y[1].oi - x[1].oi);
  // Require a meaningful two-sided concentration relative to other interior strikes.
  const peak = ordered[0];
  const magnet = peak && peak[1].oi >= 100 && peak[1].oi >= (ordered[1]?.[1].oi ?? 0) * 1.25
    ? { strike: peak[0], oi: peak[1].oi, volume: peak[1].volume, expirations: peak[1].expirations.size } : null;
  const width = clear && upside && downside ? upside.strike - downside.strike : 0;
  const midpoint = clear && upside && downside ? (upside.strike + downside.strike) / 2 : spot;
  const offset = width ? (spot - midpoint) / width : 0;
  // Range location alone is NOT a directional prediction; use it only when two-sided evidence agrees.
  const bias: Expectation["bias"] = !clear || confidence === "LOW" ? "NO CLEAR INSTITUTIONAL EXPECTATION" :
    Math.abs(offset) <= 0.12 ? "NEUTRAL" : offset < 0 ? "SLIGHTLY BULLISH" : "SLIGHTLY BEARISH";
  return {
    downside, upside, magnet,
    downTarget: magnet && magnet.strike < spot ? magnet.strike : null,
    upTarget: magnet && magnet.strike > spot ? magnet.strike : null,
    bias, confidence, clear,
  };
}
