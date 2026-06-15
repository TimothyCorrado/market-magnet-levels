import { createServerFn } from "@tanstack/react-start";

export type DailyBar = { date: string; o: number; h: number; l: number; c: number };

const UA = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json,text/plain,*/*",
};

export const fetchRecentDaily = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({ ticker: d.ticker.toUpperCase().trim() }))
  .handler(async ({ data }): Promise<DailyBar[]> => {
    const now = Math.floor(Date.now() / 1000);
    const period1 = now - 30 * 24 * 3600;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      data.ticker,
    )}?interval=1d&period1=${period1}&period2=${now}&includePrePost=false`;
    try {
      const res = await fetch(url, { headers: UA });
      if (!res.ok) return [];
      const j: any = await res.json();
      const r = j?.chart?.result?.[0];
      const ts: number[] = r?.timestamp ?? [];
      const q = r?.indicators?.quote?.[0] ?? {};
      const out: DailyBar[] = [];
      for (let i = 0; i < ts.length; i++) {
        const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
        if (o == null || h == null || l == null || c == null) continue;
        out.push({
          date: new Date(ts[i] * 1000).toISOString().slice(0, 10),
          o, h, l, c,
        });
      }
      return out.slice(-7);
    } catch {
      return [];
    }
  });
