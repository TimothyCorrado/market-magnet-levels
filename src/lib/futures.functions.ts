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
    const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
      data.symbol,
    )}`;
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
    const json: any = await res.json();
    const q = json?.quoteResponse?.result?.[0];
    if (!q) throw new Error("No futures quote returned");
    const price =
      num(q.regularMarketPrice) ??
      num(q.postMarketPrice) ??
      num(q.preMarketPrice) ??
      num(q.regularMarketPreviousClose);
    const previousClose =
      num(q.regularMarketPreviousClose) ?? num(q.previousClose) ?? price;
    if (price == null || previousClose == null)
      throw new Error("Futures price unavailable");
    const points = +(price - previousClose).toFixed(2);
    const pct = previousClose
      ? +(((price - previousClose) / previousClose) * 100).toFixed(3)
      : 0;
    return {
      symbol: data.symbol,
      price,
      previousClose,
      overnightPoints: points,
      overnightPct: pct,
      state: classify(pct),
      marketState: typeof q.marketState === "string" ? q.marketState : "UNKNOWN",
      source: "Yahoo Finance",
      ts: new Date().toISOString(),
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
