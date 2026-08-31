// Server-only Yahoo fetcher for index calibration.
// Yahoo's v8 chart endpoint is rate-limited (HTTP 429) from server IPs, so we
// use the v7 quote endpoint (the same path the options fetcher uses
// successfully) with a cookie + crumb session and exponential backoff.

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
};

let session: { cookie: string; crumb: string; ts: number } | null = null;
const SESSION_TTL = 20 * 60_000;

async function getSession() {
  if (session && Date.now() - session.ts < SESSION_TTL) return session;
  const cRes = await fetch("https://fc.yahoo.com/", { headers: BROWSER_HEADERS });
  const setCookie = cRes.headers.get("set-cookie") ?? "";
  const cookie = setCookie
    .split(",")
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
  if (!cookie) throw new Error("Yahoo cookie missing");
  const crRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { ...BROWSER_HEADERS, Cookie: cookie },
  });
  const crumb = (await crRes.text()).trim();
  if (!crumb) throw new Error("Yahoo crumb empty");
  session = { cookie, crumb, ts: Date.now() };
  return session;
}

export type IndexQuote = { symbol: string; price: number | null; ts: number | null };

/** Batch quote for SPY / ^XSP / ^GSPC — single request keeps clocks aligned. */
export async function fetchQuotes(symbols: string[]): Promise<Record<string, IndexQuote>> {
  const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
    symbols.join(","),
  )}`;
  let delay = 500;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const s = await getSession();
      const res = await fetch(`${url}&crumb=${encodeURIComponent(s.crumb)}`, {
        headers: { ...BROWSER_HEADERS, Cookie: s.cookie },
      });
      if (res.status === 401 || res.status === 403) session = null;
      if (res.ok) {
        const json: any = await res.json();
        const out: Record<string, IndexQuote> = {};
        for (const r of json?.quoteResponse?.result ?? []) {
          out[r.symbol] = {
            symbol: r.symbol,
            price: typeof r.regularMarketPrice === "number" ? r.regularMarketPrice : null,
            ts: typeof r.regularMarketTime === "number" ? r.regularMarketTime * 1000 : null,
          };
        }
        return out;
      }
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, delay));
    delay *= 2;
  }
  return {};
}

export type RichQuote = {
  symbol: string;
  price: number | null;
  changePct: number | null;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  prevClose: number | null;
  marketCap: number | null;
  preMarketPrice: number | null;
  preMarketChangePct: number | null;
  preMarketTs: number | null;
  postMarketPrice: number | null;
  postMarketChangePct: number | null;
  postMarketTs: number | null;
  ts: number | null;
};

/** Batched quote with the fields the internals engine needs. */
export async function fetchRichQuotes(symbols: string[]): Promise<Record<string, RichQuote>> {
  const out: Record<string, RichQuote> = {};
  const chunks: string[][] = [];
  for (let i = 0; i < symbols.length; i += 20) chunks.push(symbols.slice(i, i + 20));
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
        chunk.join(","),
      )}`;
      let delay = 400;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const s = await getSession();
          const res = await fetch(`${url}&crumb=${encodeURIComponent(s.crumb)}`, {
            headers: { ...BROWSER_HEADERS, Cookie: s.cookie },
          });
          if (res.status === 401 || res.status === 403) session = null;
          if (res.ok) return ((await res.json()) as any)?.quoteResponse?.result ?? [];
        } catch {
          /* retry */
        }
        await new Promise((r) => setTimeout(r, delay));
        delay *= 2;
      }
      return [] as any[];
    }),
  );
  for (const r of results.flat()) {
    out[r.symbol] = {
      symbol: r.symbol,
      price: num(r.regularMarketPrice),
      changePct: num(r.regularMarketChangePercent),
      open: num(r.regularMarketOpen),
      dayHigh: num(r.regularMarketDayHigh),
      dayLow: num(r.regularMarketDayLow),
      prevClose: num(r.regularMarketPreviousClose ?? r.previousClose),
      marketCap: num(r.marketCap),
      preMarketPrice: num(r.preMarketPrice),
      preMarketChangePct: num(r.preMarketChangePercent),
      preMarketTs: typeof r.preMarketTime === "number" ? r.preMarketTime * 1000 : null,
      postMarketPrice: num(r.postMarketPrice),
      postMarketChangePct: num(r.postMarketChangePercent),
      postMarketTs: typeof r.postMarketTime === "number" ? r.postMarketTime * 1000 : null,
      ts: typeof r.regularMarketTime === "number" ? r.regularMarketTime * 1000 : null,
    };
  }
  return out;
}

function num(v: unknown): number | null {
  return typeof v === "number" && isFinite(v) ? v : null;
}

export type Bars = {
  t: number[];
  o: (number | null)[];
  h: (number | null)[];
  l: (number | null)[];
  c: (number | null)[];
  v: (number | null)[];
  prevClose: number | null;
};

// The v8 chart endpoint is aggressively rate-limited from server IPs. Treat it
// as a best-effort enrichment: on 429 we back off for a while and the engine
// falls back to quote-only levels.
let chartCooldownUntil = 0;

export async function fetchBars(symbol: string, interval = "5m", range = "2d"): Promise<Bars | null> {
  if (Date.now() < chartCooldownUntil) return null;
  try {
    const s = await getSession().catch(() => null);
    const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol,
    )}?interval=${interval}&range=${range}${s ? `&crumb=${encodeURIComponent(s.crumb)}` : ""}`;
    const res = await fetch(url, {
      headers: { ...BROWSER_HEADERS, ...(s ? { Cookie: s.cookie } : {}) },
    });
    if (res.status === 429) {
      chartCooldownUntil = Date.now() + 10 * 60_000;
      return null;
    }
    if (!res.ok) return null;
    const r = ((await res.json()) as any)?.chart?.result?.[0];
    if (!r || !Array.isArray(r.timestamp)) return null;
    const q = r.indicators?.quote?.[0] ?? {};
    return {
      t: r.timestamp.map((x: number) => x * 1000),
      o: q.open ?? [],
      h: q.high ?? [],
      l: q.low ?? [],
      c: q.close ?? [],
      v: q.volume ?? [],
      prevClose: num(r.meta?.chartPreviousClose),
    };
  } catch {
    return null;
  }
}

export type SessionQuote = {
  symbol: string;
  marketState: string | null;
  regularPrice: number | null;
  regularTs: number | null;
  prevClose: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  preMarketPrice: number | null;
  preMarketTs: number | null;
  postMarketPrice: number | null;
  postMarketTs: number | null;
};

/** Single-symbol quote including pre/post market fields and market state. */
export async function fetchSessionQuote(symbol: string): Promise<SessionQuote | null> {
  const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbol)}`;
  let delay = 400;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const s = await getSession();
      const res = await fetch(`${url}&crumb=${encodeURIComponent(s.crumb)}`, {
        headers: { ...BROWSER_HEADERS, Cookie: s.cookie },
      });
      if (res.status === 401 || res.status === 403) session = null;
      if (res.ok) {
        const r = ((await res.json()) as any)?.quoteResponse?.result?.[0];
        if (!r) return null;
        const secs = (v: unknown) => (typeof v === "number" && isFinite(v) ? v * 1000 : null);
        return {
          symbol: r.symbol ?? symbol,
          marketState: typeof r.marketState === "string" ? r.marketState : null,
          regularPrice: num(r.regularMarketPrice),
          regularTs: secs(r.regularMarketTime),
          prevClose: num(r.regularMarketPreviousClose ?? r.previousClose),
          dayHigh: num(r.regularMarketDayHigh),
          dayLow: num(r.regularMarketDayLow),
          preMarketPrice: num(r.preMarketPrice),
          preMarketTs: secs(r.preMarketTime),
          postMarketPrice: num(r.postMarketPrice),
          postMarketTs: secs(r.postMarketTime),
        };
      }
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, delay));
    delay *= 2;
  }
  return null;
}
