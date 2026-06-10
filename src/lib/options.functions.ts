import { createServerFn } from "@tanstack/react-start";

// Standard normal PDF
function normPdf(x: number) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

// Black-Scholes gamma estimate
function bsGamma(S: number, K: number, T: number, sigma: number, r = 0.04) {
  if (!S || !K || !T || !sigma || sigma <= 0 || T <= 0) return 0;
  const d1 =
    (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T));
  return normPdf(d1) / (S * sigma * Math.sqrt(T));
}

export type StrikeRow = {
  strike: number;
  callOI: number;
  putOI: number;
  callVol: number;
  putVol: number;
  callIV: number;
  putIV: number;
  callGamma: number;
  putGamma: number;
  callGammaScore: number;
  putGammaScore: number;
  totalOI: number;
  combinedGammaScore: number;
};

export type OptionsData = {
  ticker: string;
  price: number;
  expiration: string; // YYYY-MM-DD
  expirations: { unix: number; date: string }[];
  strikes: StrikeRow[];
  callWall: number | null;
  putWall: number | null;
  oiMagnet: number | null;
  gammaWall: number | null;
  gammaMagnet: number | null;
  topSupports: { strike: number; oi: number }[];
  topResistances: { strike: number; oi: number }[];
  gammaAvailable: boolean;
};

async function yfFetch(url: string) {
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      Accept: "application/json,text/plain,*/*",
    },
  });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  return res.json();
}

export const fetchOptions = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string; expiration?: string }) => ({
    ticker: d.ticker.toUpperCase().trim(),
    expiration: d.expiration,
  }))
  .handler(async ({ data }): Promise<OptionsData> => {
    const base = `https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(data.ticker)}`;
    // First call to get expirations + price
    const first = await yfFetch(base);
    const result = first?.optionChain?.result?.[0];
    if (!result) throw new Error("No data for ticker");
    const price: number =
      result.quote?.regularMarketPrice ?? result.quote?.postMarketPrice ?? 0;
    const expUnix: number[] = result.expirationDates ?? [];
    const expirations = expUnix.map((u) => ({
      unix: u,
      date: new Date(u * 1000).toISOString().slice(0, 10),
    }));

    let chain = result.options?.[0];
    let chosenUnix = expUnix[0];
    if (data.expiration) {
      const found = expirations.find((e) => e.date === data.expiration);
      if (found && found.unix !== chosenUnix) {
        const d2 = await yfFetch(`${base}?date=${found.unix}`);
        chain = d2?.optionChain?.result?.[0]?.options?.[0];
        chosenUnix = found.unix;
      }
    }

    const calls: any[] = chain?.calls ?? [];
    const puts: any[] = chain?.puts ?? [];
    const map = new Map<number, StrikeRow>();
    const ensure = (k: number) => {
      let r = map.get(k);
      if (!r) {
        r = {
          strike: k,
          callOI: 0,
          putOI: 0,
          callVol: 0,
          putVol: 0,
          callIV: 0,
          putIV: 0,
          callGamma: 0,
          putGamma: 0,
          callGammaScore: 0,
          putGammaScore: 0,
          totalOI: 0,
          combinedGammaScore: 0,
        };
        map.set(k, r);
      }
      return r;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const T = Math.max((chosenUnix - nowSec) / (365 * 24 * 3600), 1 / 365);

    for (const c of calls) {
      const r = ensure(c.strike);
      r.callOI = c.openInterest ?? 0;
      r.callVol = c.volume ?? 0;
      r.callIV = c.impliedVolatility ?? 0;
      r.callGamma = bsGamma(price, c.strike, T, r.callIV);
      r.callGammaScore = r.callOI * r.callGamma * 100;
    }
    for (const p of puts) {
      const r = ensure(p.strike);
      r.putOI = p.openInterest ?? 0;
      r.putVol = p.volume ?? 0;
      r.putIV = p.impliedVolatility ?? 0;
      r.putGamma = bsGamma(price, p.strike, T, r.putIV);
      r.putGammaScore = r.putOI * r.putGamma * 100;
    }
    const strikes = Array.from(map.values())
      .map((r) => {
        r.totalOI = r.callOI + r.putOI;
        r.combinedGammaScore = r.callGammaScore + r.putGammaScore;
        return r;
      })
      .sort((a, b) => a.strike - b.strike);

    const above = strikes.filter((s) => s.strike > price);
    const below = strikes.filter((s) => s.strike < price);
    const callWall =
      above.reduce<StrikeRow | null>(
        (best, s) => (!best || s.callOI > best.callOI ? s : best),
        null,
      )?.strike ?? null;
    const putWall =
      below.reduce<StrikeRow | null>(
        (best, s) => (!best || s.putOI > best.putOI ? s : best),
        null,
      )?.strike ?? null;
    const oiMagnet =
      strikes.reduce<StrikeRow | null>(
        (best, s) => (!best || s.totalOI > best.totalOI ? s : best),
        null,
      )?.strike ?? null;
    const gammaWall =
      above.reduce<StrikeRow | null>(
        (best, s) => (!best || s.callGammaScore > best.callGammaScore ? s : best),
        null,
      )?.strike ?? null;
    const gammaMagnet =
      strikes.reduce<StrikeRow | null>(
        (best, s) =>
          !best || s.combinedGammaScore > best.combinedGammaScore ? s : best,
        null,
      )?.strike ?? null;

    const topSupports = below
      .slice()
      .sort((a, b) => b.putOI - a.putOI)
      .slice(0, 5)
      .map((s) => ({ strike: s.strike, oi: s.putOI }));
    const topResistances = above
      .slice()
      .sort((a, b) => b.callOI - a.callOI)
      .slice(0, 5)
      .map((s) => ({ strike: s.strike, oi: s.callOI }));

    const gammaAvailable = strikes.some((s) => s.callIV > 0 || s.putIV > 0);

    return {
      ticker: data.ticker,
      price,
      expiration: new Date(chosenUnix * 1000).toISOString().slice(0, 10),
      expirations,
      strikes,
      callWall,
      putWall,
      oiMagnet,
      gammaWall,
      gammaMagnet,
      topSupports,
      topResistances,
      gammaAvailable,
    };
  });
