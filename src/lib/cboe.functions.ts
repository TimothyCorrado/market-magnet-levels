// CBOE Delayed Quotes — primary institutional SPX data source.
//
// Endpoint: https://cdn.cboe.com/api/global/delayed_quotes/options/_SPX.json
// Provides real open interest, IV, and greeks (delta/gamma/vega/theta/rho)
// for the entire SPX option chain across every listed expiration.
//
// OCC symbol layout (e.g. "SPXW260717C05000000"):
//   root  : "SPX" | "SPXW"
//   yymmdd: 6 digits
//   side  : "C" | "P"
//   strike: 8 digits, ×1000

import { createServerFn } from "@tanstack/react-start";
import type { OptionsData, OIStats, StrikeRow, RawOptionSample } from "@/lib/options.functions";

const CBOE_URL = "https://cdn.cboe.com/api/global/delayed_quotes/options/_SPX.json";
const CACHE_TTL_MS = 5 * 60 * 1000;
const HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
};

type CboeOption = {
  option: string;
  bid?: number;
  ask?: number;
  iv?: number;
  open_interest?: number;
  volume?: number;
  delta?: number;
  gamma?: number;
  vega?: number;
  theta?: number;
  rho?: number;
  last_trade_price?: number;
};

type CboeResponse = {
  data: {
    current_price?: number;
    options: CboeOption[];
    last_trade_time?: string;
  };
  timestamp?: string;
};

function parseOptionSymbol(sym: string): { exp: string; side: "C" | "P"; strike: number } | null {
  // Match SPX/SPXW root, 6-digit yymmdd, C/P, 8-digit strike.
  const m = /^([A-Z]+)(\d{6})([CP])(\d{8})$/.exec(sym);
  if (!m) return null;
  const yy = +m[2].slice(0, 2);
  const mm = +m[2].slice(2, 4);
  const dd = +m[2].slice(4, 6);
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  const exp = `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  const side = m[3] as "C" | "P";
  const strike = +m[4] / 1000;
  return { exp, side, strike };
}

function mid(o: CboeOption): number {
  const b = o.bid ?? 0;
  const a = o.ask ?? 0;
  if (b > 0 && a > 0) return (b + a) / 2;
  return o.last_trade_price ?? 0;
}

function buildChainForExpiration(
  ticker: string,
  spot: number,
  expIso: string,
  opts: CboeOption[],
  allExpirations: { unix: number; date: string }[],
  asOfTs: string,
): OptionsData {
  const map = new Map<number, StrikeRow>();
  const ensure = (k: number): StrikeRow => {
    let r = map.get(k);
    if (!r) {
      r = {
        strike: k, callOI: 0, putOI: 0, callVol: 0, putVol: 0,
        callIV: 0, putIV: 0, callGamma: 0, putGamma: 0,
        callGammaScore: 0, putGammaScore: 0, totalOI: 0, combinedGammaScore: 0,
        callMid: 0, putMid: 0,
      };
      map.set(k, r);
    }
    return r;
  };

  let callsLoaded = 0;
  let putsLoaded = 0;

  for (const o of opts) {
    const p = parseOptionSymbol(o.option);
    if (!p || p.exp !== expIso) continue;
    const row = ensure(p.strike);
    if (p.side === "C") {
      callsLoaded++;
      row.callOI = o.open_interest ?? 0;
      row.callVol = o.volume ?? 0;
      row.callIV = o.iv ?? 0;
      row.callGamma = o.gamma ?? 0;
      row.callGammaScore = row.callOI * row.callGamma * 100;
      row.callMid = mid(o);
    } else {
      putsLoaded++;
      row.putOI = o.open_interest ?? 0;
      row.putVol = o.volume ?? 0;
      row.putIV = o.iv ?? 0;
      row.putGamma = o.gamma ?? 0;
      row.putGammaScore = row.putOI * row.putGamma * 100;
      row.putMid = mid(o);
    }
  }

  const strikes = Array.from(map.values())
    .map((r) => {
      r.totalOI = r.callOI + r.putOI;
      r.combinedGammaScore = r.callGammaScore + r.putGammaScore;
      return r;
    })
    .sort((a, b) => a.strike - b.strike);

  // Wall calculations (kept consistent with options.functions.ts).
  const above = strikes.filter((s) => s.strike > spot);
  const below = strikes.filter((s) => s.strike < spot);
  const best = (arr: StrikeRow[], key: (s: StrikeRow) => number) =>
    arr.reduce<StrikeRow | null>((b, s) => (!b || key(s) > key(b) ? s : b), null);
  const callWall = best(above, (s) => s.callOI)?.strike ?? null;
  const putWall = best(below, (s) => s.putOI)?.strike ?? null;
  const oiMagnet = best(strikes, (s) => s.totalOI)?.strike ?? null;
  const gammaWall = best(above, (s) => s.callGammaScore)?.strike ?? null;
  const gammaMagnet = best(strikes, (s) => s.combinedGammaScore)?.strike ?? null;
  const topSupports = below.slice().sort((a, b) => b.putOI - a.putOI).slice(0, 5)
    .map((s) => ({ strike: s.strike, oi: s.putOI }));
  const topResistances = above.slice().sort((a, b) => b.callOI - a.callOI).slice(0, 5)
    .map((s) => ({ strike: s.strike, oi: s.callOI }));

  const totalCallOI = strikes.reduce((a, r) => a + r.callOI, 0);
  const totalPutOI = strikes.reduce((a, r) => a + r.putOI, 0);
  const callsWithOI = strikes.filter((r) => r.callOI > 0).length;
  const putsWithOI = strikes.filter((r) => r.putOI > 0).length;
  const oiStats: OIStats = {
    callsLoaded, putsLoaded,
    callsWithOI, putsWithOI,
    avgCallOI: callsWithOI ? totalCallOI / callsWithOI : 0,
    avgPutOI: putsWithOI ? totalPutOI / putsWithOI : 0,
    maxCallOI: strikes.reduce((m, r) => Math.max(m, r.callOI), 0),
    maxPutOI: strikes.reduce((m, r) => Math.max(m, r.putOI), 0),
    totalCallOI, totalPutOI,
    totalCallVol: strikes.reduce((a, r) => a + r.callVol, 0),
    totalPutVol: strikes.reduce((a, r) => a + r.putVol, 0),
  };

  const rawSample: RawOptionSample[] = strikes.slice(0, 5).map((r) => ({
    strike: r.strike,
    callOI: r.callOI || null,
    putOI: r.putOI || null,
    callVol: r.callVol || null,
    putVol: r.putVol || null,
    callIV: r.callIV || null,
    putIV: r.putIV || null,
  }));

  return {
    ticker,
    price: spot,
    session: {
      state: "REGULAR",
      source: "Regular Session",
      regularPrice: spot,
      preMarketPrice: null,
      postMarketPrice: null,
      extendedChange: null,
      extendedChangePct: null,
      warning: null,
    },
    expiration: expIso,
    expirations: allExpirations,
    strikes,
    callWall, putWall, oiMagnet, gammaWall, gammaMagnet,
    topSupports, topResistances,
    gammaAvailable: strikes.some((s) => s.callGamma > 0 || s.putGamma > 0),
    // Cast through unknown so we can extend the union without editing options.functions.ts.
    oiSource: "cboe" as unknown as OptionsData["oiSource"],
    oiStats,
    rawSample,
    cached: false,
    cachedAt: asOfTs,
  };
}

export const fetchCboeSpxChain = createServerFn({ method: "GET" })
  .inputValidator((d: { expiration?: string } | undefined) => ({
    expiration: d?.expiration,
  }))
  .handler(async ({ data }): Promise<OptionsData> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const cacheKey = "CBOE_SPX_RAW";

    // 1. Try cache
    const { data: cached } = await supabaseAdmin
      .from("options_cache" as any)
      .select("data, updated_at")
      .eq("cache_key", cacheKey)
      .maybeSingle();

    let raw: CboeResponse | null = null;
    let asOf: string | null = null;
    const cachedAge = cached
      ? Date.now() - new Date((cached as any).updated_at).getTime()
      : Infinity;

    if (cached && cachedAge < CACHE_TTL_MS) {
      raw = (cached as any).data as CboeResponse;
      asOf = (cached as any).updated_at as string;
    } else {
      try {
        const res = await fetch(CBOE_URL, { headers: HEADERS });
        if (!res.ok) throw new Error(`CBOE HTTP ${res.status}`);
        raw = (await res.json()) as CboeResponse;
        asOf = new Date().toISOString();
        await supabaseAdmin
          .from("options_cache" as any)
          .upsert({ cache_key: cacheKey, data: raw, updated_at: asOf });
      } catch (err: any) {
        if (cached) {
          raw = (cached as any).data as CboeResponse;
          asOf = (cached as any).updated_at as string;
        } else {
          throw new Error(`CBOE delayed quotes unavailable: ${err?.message ?? String(err)}`);
        }
      }
    }

    if (!raw?.data) throw new Error("CBOE response empty");
    const spot = raw.data.current_price ?? 0;
    if (!spot) throw new Error("CBOE response missing SPX spot price");

    // Build expiration list
    const expSet = new Set<string>();
    for (const o of raw.data.options) {
      const p = parseOptionSymbol(o.option);
      if (p) expSet.add(p.exp);
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    const expirations = Array.from(expSet)
      .filter((e) => e >= todayIso)
      .sort()
      .map((date) => ({
        date,
        unix: Math.floor(new Date(date + "T16:00:00-04:00").getTime() / 1000),
      }));
    if (!expirations.length) throw new Error("CBOE returned no future expirations");

    const target =
      data.expiration && expirations.find((e) => e.date === data.expiration)
        ? data.expiration
        : expirations[0].date;

    const out = buildChainForExpiration("^SPX", spot, target, raw.data.options, expirations, asOf!);
    out.cached = cachedAge < CACHE_TTL_MS;
    return out;
  });
