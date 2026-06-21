import { createServerFn } from "@tanstack/react-start";

/**
 * Futures Confirmation Engine — v1 (ES E-mini S&P 500).
 *
 * Designed for extension: VIX, QQQ, NVDA, etc. each become an additional
 * confirmation source feeding the Trade Command Center. This file owns the
 * Yahoo futures quote and historical-aggregation server fns; pure scoring
 * lives in src/lib/confirmation-engine.ts so it can be tested in isolation.
 */

export type FuturesQuote = {
  symbol: string;
  price: number;
  previousClose: number;
  overnightPoints: number;
  overnightPct: number;
  state: "Bullish" | "Bearish" | "Neutral";
  marketState: string;
  source: string;
  ts: string;
  stale?: boolean;
};

const HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
};

function classify(pct: number): FuturesQuote["state"] {
  if (pct > 0.15) return "Bullish";
  if (pct < -0.15) return "Bearish";
  return "Neutral";
}

export const fetchFuturesQuote = createServerFn({ method: "GET" })
  .inputValidator((d: { symbol?: string }) => ({
    symbol: (d?.symbol ?? "ES=F").toUpperCase().trim(),
  }))
  .handler(async ({ data }): Promise<FuturesQuote> => {
    const num = (v: any): number | null =>
      typeof v === "number" && isFinite(v) ? v : null;

    // Yahoo's v7/quote endpoint now requires a crumb cookie and returns 401
    // anonymously. v8/chart works without auth and gives us last price + prev
    // close via meta. Fall back to query2 if query1 rate-limits.
    const path = `/v8/finance/chart/${encodeURIComponent(data.symbol)}?interval=1m&range=1d&includePrePost=true`;
    const hosts = [
      `https://query1.finance.yahoo.com${path}`,
      `https://query2.finance.yahoo.com${path}`,
    ];
    let json: any = null;
    let lastErr: string | null = null;
    for (const url of hosts) {
      try {
        const res = await fetch(url, { headers: HEADERS });
        if (!res.ok) { lastErr = `Yahoo HTTP ${res.status}`; continue; }
        json = await res.json();
        if (json) break;
      } catch (e: any) {
        lastErr = e?.message ?? "fetch failed";
      }
    }
    if (!json) throw new Error(lastErr ?? "Futures fetch failed");

    const result = json?.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta) throw new Error("No futures quote returned");

    const price =
      num(meta.regularMarketPrice) ??
      num(meta.postMarketPrice) ??
      num(meta.preMarketPrice) ??
      num(meta.chartPreviousClose);
    const previousClose =
      num(meta.chartPreviousClose) ??
      num(meta.previousClose) ??
      num(meta.regularMarketPreviousClose) ??
      price;
    if (price == null || previousClose == null)
      throw new Error("Futures price unavailable");

    const points = +(price - previousClose).toFixed(2);
    const pct = previousClose
      ? +(((price - previousClose) / previousClose) * 100).toFixed(3)
      : 0;
    const tsSec =
      num(meta.regularMarketTime) ??
      num(result?.timestamp?.[result.timestamp.length - 1]);
    const ts = tsSec
      ? new Date(tsSec * 1000).toISOString()
      : new Date().toISOString();
    return {
      symbol: data.symbol,
      price,
      previousClose,
      overnightPoints: points,
      overnightPct: pct,
      state: classify(pct),
      marketState: typeof meta.marketState === "string" ? meta.marketState : "UNKNOWN",
      source: "Yahoo Finance",
      ts,
    };
  });

export type FuturesStateStats = {
  state: "Bullish" | "Neutral" | "Bearish";
  samples: number;
  counted: number;
  wins: number;
  winRate: number | null;
};
export type FuturesWinRates = {
  ticker: string;
  totalRows: number;
  bullish: FuturesStateStats;
  neutral: FuturesStateStats;
  bearish: FuturesStateStats;
};

export const fetchFuturesWinRates = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({
    ticker: d.ticker.toUpperCase(),
  }))
  .handler(async ({ data }): Promise<FuturesWinRates> => {
    const { supabaseAdmin } = await import(
      "@/integrations/supabase/client.server"
    );
    const { data: rows } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .select("futures_state, bias, call_success, put_success")
      .eq("ticker", data.ticker)
      .not("futures_state", "is", null)
      .limit(2000);
    const arr = ((rows ?? []) as unknown) as Array<{
      futures_state: string | null;
      bias: string | null;
      call_success: boolean | null;
      put_success: boolean | null;
    }>;
    const tally = (label: "Bullish" | "Neutral" | "Bearish"): FuturesStateStats => {
      const subset = arr.filter((r) => r.futures_state === label);
      let wins = 0;
      let counted = 0;
      for (const r of subset) {
        let success: boolean | null = null;
        if (r.bias === "Bullish") success = r.call_success;
        else if (r.bias === "Bearish") success = r.put_success;
        else
          success =
            r.call_success === true || r.put_success === true
              ? true
              : r.call_success === false && r.put_success === false
                ? false
                : null;
        if (success === null) continue;
        counted += 1;
        if (success) wins += 1;
      }
      return {
        state: label,
        samples: subset.length,
        counted,
        wins,
        winRate: counted ? Math.round((wins / counted) * 100) : null,
      };
    };
    return {
      ticker: data.ticker,
      totalRows: arr.length,
      bullish: tally("Bullish"),
      neutral: tally("Neutral"),
      bearish: tally("Bearish"),
    };
  });
