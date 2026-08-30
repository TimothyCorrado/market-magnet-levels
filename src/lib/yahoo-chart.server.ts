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
