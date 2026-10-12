import { createServerFn } from "@tanstack/react-start";
import { getSafeIV } from "@/lib/gex-engine";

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
  callMid: number;
  putMid: number;
};

export type SessionInfo = {
  state: "PRE" | "REGULAR" | "POST" | "CLOSED";
  source: "Premarket" | "Regular Session" | "After Hours" | "Previous Close";
  regularPrice: number;
  preMarketPrice: number | null;
  postMarketPrice: number | null;
  extendedChange: number | null;
  extendedChangePct: number | null;
  warning: string | null;
};

export type RawOptionSample = {
  strike: number;
  callOI: number | null;
  putOI: number | null;
  callVol: number | null;
  putVol: number | null;
  callIV: number | null;
  putIV: number | null;
};

export type OIStats = {
  callsLoaded: number;
  putsLoaded: number;
  callsWithOI: number;
  putsWithOI: number;
  avgCallOI: number;
  avgPutOI: number;
  maxCallOI: number;
  maxPutOI: number;
  totalCallOI: number;
  totalPutOI: number;
  totalCallVol: number;
  totalPutVol: number;
};

export type OptionsData = {
  ticker: string;
  price: number;
  session: SessionInfo;
  expiration: string;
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
  /** "yahoo" = real OI from Yahoo; "cboe" = real OI/greeks from CBOE Delayed Quotes; "csv" = user-uploaded SPX chain CSV; "proxy-premium" = OI synthesized from mid price when the upstream feed returned none. */
  oiSource: "yahoo" | "cboe" | "csv" | "proxy-premium";
  oiStats: OIStats;
  rawSample: RawOptionSample[];
  providerTimestamp?: string | null;
  localFetchTimestamp?: string;
  cached?: boolean;
  cachedAt?: string;
};

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 800;

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
};

class RateLimitError extends Error {
  constructor() {
    super("Yahoo Finance rate limit hit. Try again in a few minutes.");
  }
}

// Yahoo session: cookie + crumb (cached in-memory per worker)
let session: { cookie: string; crumb: string; ts: number } | null = null;
const SESSION_TTL = 30 * 60_000;

async function getSession(): Promise<{ cookie: string; crumb: string }> {
  if (session && Date.now() - session.ts < SESSION_TTL) return session;
  // Step 1: get cookie
  const cRes = await fetch("https://fc.yahoo.com/", { headers: BROWSER_HEADERS });
  const setCookie = cRes.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(",").map((c) => c.split(";")[0].trim()).filter(Boolean).join("; ");
  if (!cookie) throw new Error("Yahoo cookie missing");
  // Step 2: get crumb
  const crRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { ...BROWSER_HEADERS, Cookie: cookie },
  });
  if (!crRes.ok) throw new Error(`Yahoo crumb HTTP ${crRes.status}`);
  const crumb = (await crRes.text()).trim();
  if (!crumb) throw new Error("Yahoo crumb empty");
  session = { cookie, crumb, ts: Date.now() };
  return session;
}

async function yfFetch(url: string): Promise<any> {
  let backoff = INITIAL_BACKOFF_MS;
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const s = await getSession();
      const sep = url.includes("?") ? "&" : "?";
      const res = await fetch(`${url}${sep}crumb=${encodeURIComponent(s.crumb)}`, {
        headers: { ...BROWSER_HEADERS, Cookie: s.cookie },
      });
      if (res.status === 429) {
        lastErr = new RateLimitError();
      } else if (res.status === 401 || res.status === 403) {
        session = null; // force refresh
        lastErr = new Error(`Yahoo HTTP ${res.status}`);
      } else if (!res.ok) {
        lastErr = new Error(`Yahoo HTTP ${res.status}`);
        if (res.status < 500) throw lastErr;
      } else {
        return await res.json();
      }
    } catch (e: any) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (
        !(lastErr instanceof RateLimitError) &&
        !/HTTP (5|401|403)/.test(lastErr.message) &&
        !/fetch|cookie|crumb/i.test(lastErr.message)
      ) {
        throw lastErr;
      }
    }
    if (attempt < MAX_RETRIES - 1) {
      await new Promise((r) => setTimeout(r, backoff));
      backoff *= 2;
    }
  }
  throw lastErr ?? new Error("Yahoo fetch failed");
}

function buildOptionsData(
  ticker: string,
  first: any,
  second: any | null,
  requestedExpiration: string | undefined,
): OptionsData {
  const result = first?.optionChain?.result?.[0];
  if (!result) throw new Error("No data for ticker");
  const quote = result.quote ?? {};
  const num = (v: any): number | null => (typeof v === "number" && isFinite(v) ? v : null);
  const regularPrice: number = num(quote.regularMarketPrice) ?? num(quote.regularMarketPreviousClose) ?? 0;
  const previousClose: number | null = num(quote.regularMarketPreviousClose);
  const preMarketPrice: number | null = num(quote.preMarketPrice);
  const postMarketPrice: number | null = num(quote.postMarketPrice);
  const rawState: string = typeof quote.marketState === "string" ? quote.marketState : "CLOSED";
  let state: SessionInfo["state"] = "CLOSED";
  if (rawState === "PRE" || rawState === "PREPRE") state = "PRE";
  else if (rawState === "REGULAR") state = "REGULAR";
  else if (rawState === "POST" || rawState === "POSTPOST") state = "POST";

  let price = regularPrice;
  let source: SessionInfo["source"] = "Regular Session";
  let warning: string | null = null;
  if (state === "PRE") {
    if (preMarketPrice) {
      price = preMarketPrice;
      source = "Premarket";
    } else {
      source = "Previous Close";
      warning = "Using previous close because live premarket data is unavailable.";
    }
  } else if (state === "POST") {
    if (postMarketPrice) {
      price = postMarketPrice;
      source = "After Hours";
    } else {
      source = "Previous Close";
      warning = "Using previous close because live extended-hours data is unavailable.";
    }
  } else if (state === "CLOSED") {
    source = "Previous Close";
  }
  const extPrice = source === "Premarket" ? preMarketPrice : source === "After Hours" ? postMarketPrice : null;
  const extendedChange = extPrice != null && regularPrice ? extPrice - regularPrice : null;
  const extendedChangePct =
    extendedChange != null && regularPrice ? (extendedChange / regularPrice) * 100 : null;
  const session: SessionInfo = {
    state, source, regularPrice, preMarketPrice, postMarketPrice,
    extendedChange, extendedChangePct, warning,
  };
  const expUnix: number[] = result.expirationDates ?? [];
  const expirations = expUnix.map((u: number) => ({
    unix: u,
    date: new Date(u * 1000).toISOString().slice(0, 10),
  }));

  let chain = result.options?.[0];
  let chosenUnix = expUnix[0];
  if (requestedExpiration && second) {
    chain = second?.optionChain?.result?.[0]?.options?.[0];
    const f = expirations.find((e) => e.date === requestedExpiration);
    if (f) chosenUnix = f.unix;
  }

  const calls: any[] = chain?.calls ?? [];
  const puts: any[] = chain?.puts ?? [];
  const map = new Map<number, StrikeRow>();
  const ensure = (k: number) => {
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
  const nowSec = Math.floor(Date.now() / 1000);
  const T = Math.max((chosenUnix - nowSec) / (365 * 24 * 3600), 1 / 365);
  const expDate = new Date(chosenUnix * 1000).toISOString().slice(0, 10);

  const mid = (o: any): number => {
    const b = num(o?.bid), a = num(o?.ask), l = num(o?.lastPrice);
    if (b != null && a != null && b > 0 && a > 0) return (b + a) / 2;
    return l ?? 0;
  };

  for (const c of calls) {
    const r = ensure(c.strike);
    r.callOI = c.openInterest ?? 0;
    r.callVol = c.volume ?? 0;
    r.callIV = c.impliedVolatility ?? 0;
    r.callGamma = bsGamma(price, c.strike, T, getSafeIV(r.callIV, expDate));
    r.callGammaScore = r.callOI * r.callGamma * 100;
    r.callMid = mid(c);
  }
  for (const p of puts) {
    const r = ensure(p.strike);
    r.putOI = p.openInterest ?? 0;
    r.putVol = p.volume ?? 0;
    r.putIV = p.impliedVolatility ?? 0;
    r.putGamma = bsGamma(price, p.strike, T, getSafeIV(r.putIV, expDate));
    r.putGammaScore = r.putOI * r.putGamma * 100;
    r.putMid = mid(p);
  }
  // ---- Raw OI stats (computed BEFORE any proxy synthesis) ----
  const rawCallOIs = calls.map((c) => (typeof c?.openInterest === "number" ? c.openInterest : null));
  const rawPutOIs = puts.map((p) => (typeof p?.openInterest === "number" ? p.openInterest : null));
  const rawCallVols = calls.map((c) => (typeof c?.volume === "number" ? c.volume : null));
  const rawPutVols = puts.map((p) => (typeof p?.volume === "number" ? p.volume : null));
  const sumPos = (xs: (number | null)[]) => xs.reduce<number>((a, v) => a + (v && v > 0 ? v : 0), 0);
  const countPos = (xs: (number | null)[]) => xs.reduce<number>((a, v) => a + (v && v > 0 ? 1 : 0), 0);
  const maxPos = (xs: (number | null)[]) => xs.reduce<number>((a, v) => (v && v > a ? v : a), 0);
  const callsWithOI = countPos(rawCallOIs);
  const putsWithOI = countPos(rawPutOIs);
  const totalCallOI = sumPos(rawCallOIs);
  const totalPutOI = sumPos(rawPutOIs);
  const oiStats: OIStats = {
    callsLoaded: calls.length,
    putsLoaded: puts.length,
    callsWithOI,
    putsWithOI,
    avgCallOI: callsWithOI ? totalCallOI / callsWithOI : 0,
    avgPutOI: putsWithOI ? totalPutOI / putsWithOI : 0,
    maxCallOI: maxPos(rawCallOIs),
    maxPutOI: maxPos(rawPutOIs),
    totalCallOI,
    totalPutOI,
    totalCallVol: sumPos(rawCallVols),
    totalPutVol: sumPos(rawPutVols),
  };
  const rawSample: RawOptionSample[] = [];
  const maxSample = Math.min(5, Math.max(calls.length, puts.length));
  for (let i = 0; i < maxSample; i++) {
    const c = calls[i] ?? {};
    const p = puts[i] ?? {};
    rawSample.push({
      strike: c.strike ?? p.strike ?? 0,
      callOI: typeof c.openInterest === "number" ? c.openInterest : null,
      putOI: typeof p.openInterest === "number" ? p.openInterest : null,
      callVol: typeof c.volume === "number" ? c.volume : null,
      putVol: typeof p.volume === "number" ? p.volume : null,
      callIV: typeof c.impliedVolatility === "number" ? c.impliedVolatility : null,
      putIV: typeof p.impliedVolatility === "number" ? p.impliedVolatility : null,
    });
  }

  // ---- Detect missing-OI chain (typical for ^SPX index options on Yahoo) ----
  // If Yahoo reported zero real OI across the entire chain, fall back to a
  // premium-based depth proxy so OI-rank logic (Put/Call/Magnet walls) still
  // surfaces a meaningful institutional strike instead of an arbitrary tie-break.
  const oiSource: "yahoo" | "proxy-premium" =
    totalCallOI === 0 && totalPutOI === 0 ? "proxy-premium" : "yahoo";
  if (oiSource === "proxy-premium") {
    for (const r of map.values()) {
      // round(mid * 1000) — keeps integer-ish values comparable to real OI scales
      r.callOI = Math.max(0, Math.round(r.callMid * 1000));
      r.putOI = Math.max(0, Math.round(r.putMid * 1000));
      r.callGammaScore = r.callOI * r.callGamma * 100;
      r.putGammaScore = r.putOI * r.putGamma * 100;
    }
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
  const best = (arr: StrikeRow[], key: (s: StrikeRow) => number) =>
    arr.reduce<StrikeRow | null>(
      (b, s) => (!b || key(s) > key(b) ? s : b),
      null,
    );

  const callWall = best(above, (s) => s.callOI)?.strike ?? null;
  const putWall = best(below, (s) => s.putOI)?.strike ?? null;
  const oiMagnet = best(strikes, (s) => s.totalOI)?.strike ?? null;
  const gammaWall = best(above, (s) => s.callGammaScore)?.strike ?? null;
  const gammaMagnet = best(strikes, (s) => s.combinedGammaScore)?.strike ?? null;

  const topSupports = below.slice().sort((a, b) => b.putOI - a.putOI).slice(0, 5)
    .map((s) => ({ strike: s.strike, oi: s.putOI }));
  const topResistances = above.slice().sort((a, b) => b.callOI - a.callOI).slice(0, 5)
    .map((s) => ({ strike: s.strike, oi: s.callOI }));

  const gammaAvailable = strikes.some((s) => s.callIV > 0 || s.putIV > 0);

  return {
    ticker,
    price,
    session,
    expiration: new Date(chosenUnix * 1000).toISOString().slice(0, 10),
    expirations,
    strikes,
    callWall, putWall, oiMagnet, gammaWall, gammaMagnet,
    topSupports, topResistances, gammaAvailable,
    oiSource, oiStats, rawSample,
  };
}

export const fetchOptions = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string; expiration?: string }) => ({
    ticker: d.ticker.toUpperCase().trim(),
    expiration: d.expiration,
  }))
  .handler(async ({ data }): Promise<OptionsData> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const cacheKey = `${data.ticker}:${data.expiration ?? "default"}`;

    const hydrate = (raw: any, updatedAt: string): OptionsData => {
      const d = (raw ?? {}) as Partial<OptionsData>;
      const price = typeof d.price === "number" && isFinite(d.price) ? d.price : 0;
      const session: SessionInfo = (d as any).session ?? {
        state: "CLOSED",
        source: "Previous Close",
        regularPrice: price,
        preMarketPrice: null,
        postMarketPrice: null,
        extendedChange: null,
        extendedChangePct: null,
        warning: null,
      };
      const oiSource: "yahoo" | "proxy-premium" =
        (d as any).oiSource === "proxy-premium" ? "proxy-premium" : "yahoo";
      const oiStats: OIStats = (d as any).oiStats ?? {
        callsLoaded: 0, putsLoaded: 0, callsWithOI: 0, putsWithOI: 0,
        avgCallOI: 0, avgPutOI: 0, maxCallOI: 0, maxPutOI: 0,
        totalCallOI: 0, totalPutOI: 0, totalCallVol: 0, totalPutVol: 0,
      };
      const rawSample: RawOptionSample[] = (d as any).rawSample ?? [];
      return {
        ...(d as OptionsData),
        price,
        session,
        oiSource,
        oiStats,
        rawSample,
        providerTimestamp: (d as OptionsData).providerTimestamp ?? null,
        localFetchTimestamp: (d as OptionsData).localFetchTimestamp ?? updatedAt,
        cached: true,
        cachedAt: updatedAt,
      };
    };

    // 1. Try fresh cache
    const { data: cached } = await supabaseAdmin
      .from("options_cache" as any)
      .select("data, updated_at")
      .eq("cache_key", cacheKey)
      .maybeSingle();

    const cachedAge = cached
      ? Date.now() - new Date((cached as any).updated_at).getTime()
      : Infinity;

    const tradierToken = process.env["TRADIER_API_TOKEN"];
    const ttl = tradierToken ? 60_000 : CACHE_TTL_MS;
    if (cached && cachedAge < ttl) {
      return hydrate((cached as any).data, (cached as any).updated_at);
    }


    // 2. Fetch fresh (Tradier if configured, else Yahoo)
    const base = `https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(data.ticker)}`;
    try {
      let first: any;
      let second: any = null;
      let usedTradier = false;
      if (tradierToken) {
        try {
          const { fetchTradierYahooShape } = await import("./tradier.server");
          const t = await fetchTradierYahooShape(data.ticker, tradierToken, data.expiration);
          first = t.first;
          second = t.second;
          usedTradier = true;
        } catch (e) {
          console.error("Tradier fetch failed, falling back to Yahoo:", e);
        }
      }
      if (!usedTradier) {
        first = await yfFetch(base);
        if (data.expiration) {
          const expUnix: number[] = first?.optionChain?.result?.[0]?.expirationDates ?? [];
          const target = expUnix.find(
            (u) => new Date(u * 1000).toISOString().slice(0, 10) === data.expiration,
          );
          if (target && target !== expUnix[0]) {
            second = await yfFetch(`${base}?date=${target}`);
          }
        }
      }
      const localFetchTimestamp = new Date().toISOString();
      const result: OptionsData = {
        ...buildOptionsData(data.ticker, first, second, data.expiration),
        providerTimestamp: null,
        localFetchTimestamp,
        cachedAt: localFetchTimestamp,
      };

      // Persist
      await supabaseAdmin
        .from("options_cache" as any)
        .upsert({ cache_key: cacheKey, data: result, updated_at: localFetchTimestamp });

      return result;
    } catch (err: any) {
      // 3. Fallback to stale cache if available
      if (cached) {
        return hydrate((cached as any).data, (cached as any).updated_at);
      }
      if (err instanceof RateLimitError) throw err;
      throw new Error(err?.message ?? "Failed to fetch options");
    }
  });

// Lightweight spot price endpoint — for 10s live polling.
// Does NOT touch options chain or DB. Falls back to options_cache.data.price if Yahoo fails.
export const fetchSpotPrice = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({
    ticker: d.ticker.toUpperCase().trim(),
  }))
  .handler(
    async ({
      data,
    }): Promise<{ ticker: string; price: number; state: SessionInfo["state"]; source: string; ts: string; stale?: boolean }> => {
      const num = (v: any): number | null =>
        typeof v === "number" && isFinite(v) ? v : null;
      try {
        const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
          data.ticker,
        )}`;
        const json = await yfFetch(url);
        const q = json?.quoteResponse?.result?.[0];
        if (!q) throw new Error("No quote");
        const regular = num(q.regularMarketPrice);
        const pre = num(q.preMarketPrice);
        const post = num(q.postMarketPrice);
        const rawState: string = typeof q.marketState === "string" ? q.marketState : "CLOSED";
        let state: SessionInfo["state"] = "CLOSED";
        let source = "Previous Close";
        let price = regular ?? num(q.regularMarketPreviousClose) ?? 0;
        if (rawState === "PRE" || rawState === "PREPRE") {
          state = "PRE";
          if (pre) { price = pre; source = "Premarket"; }
        } else if (rawState === "REGULAR") {
          state = "REGULAR"; source = "Regular Session";
        } else if (rawState === "POST" || rawState === "POSTPOST") {
          state = "POST";
          if (post) { price = post; source = "After Hours"; }
        }
        if (!price || !isFinite(price)) throw new Error("No price");
        return { ticker: data.ticker, price, state, source, ts: new Date().toISOString() };
      } catch (err) {
        // Fallback to cached options data
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data: cached } = await supabaseAdmin
            .from("options_cache" as any)
            .select("data, updated_at")
            .eq("cache_key", `${data.ticker}:default`)
            .maybeSingle();
          const p = num((cached as any)?.data?.price);
          if (p != null) {
            return {
              ticker: data.ticker,
              price: p,
              state: "CLOSED",
              source: "Cached",
              ts: (cached as any).updated_at,
              stale: true,
            };
          }
        } catch {}
        throw err instanceof Error ? err : new Error(String(err));
      }
    },
  );
