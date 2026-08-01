// VIX statistics — current level, previous close, and 5/20-day averages.
// Sourced from Yahoo's public chart endpoint (no auth required).

import { createServerFn } from "@tanstack/react-start";

export type VixStats = {
  price: number;
  previousClose: number;
  changePct: number;
  avg5: number | null;
  avg20: number | null;
  ts: string;
  source: string;
};

const HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
};

export const fetchVixStats = createServerFn({ method: "GET" }).handler(
  async (): Promise<VixStats> => {
    const num = (v: unknown): number | null =>
      typeof v === "number" && isFinite(v) ? v : null;

    const path =
      "/v8/finance/chart/%5EVIX?interval=1d&range=3mo&includePrePost=false";
    const hosts = [
      `https://query1.finance.yahoo.com${path}`,
      `https://query2.finance.yahoo.com${path}`,
    ];
    let json: any = null;
    let lastErr: string | null = null;
    for (const url of hosts) {
      try {
        const res = await fetch(url, { headers: HEADERS });
        if (!res.ok) {
          lastErr = `Yahoo HTTP ${res.status}`;
          continue;
        }
        json = await res.json();
        if (json) break;
      } catch (e: any) {
        lastErr = e?.message ?? "fetch failed";
      }
    }
    if (!json) throw new Error(lastErr ?? "VIX fetch failed");

    const result = json?.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta) throw new Error("No VIX quote returned");

    const closes: number[] = ((result?.indicators?.quote?.[0]?.close ?? []) as any[])
      .map((v) => num(v))
      .filter((v): v is number => v != null);

    const price = num(meta.regularMarketPrice) ?? closes[closes.length - 1] ?? null;
    const previousClose =
      num(meta.chartPreviousClose) ??
      num(meta.previousClose) ??
      closes[closes.length - 2] ??
      price;
    if (price == null || previousClose == null)
      throw new Error("VIX price unavailable");

    // Historical window excludes today's still-forming bar when present.
    const hist = closes.slice(0, -1);
    const avg = (n: number): number | null => {
      const slice = hist.slice(-n);
      if (slice.length < Math.min(n, 3)) return null;
      return +(slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(2);
    };

    const tsSec = num(meta.regularMarketTime);
    return {
      price: +price.toFixed(2),
      previousClose: +previousClose.toFixed(2),
      changePct: previousClose
        ? +(((price - previousClose) / previousClose) * 100).toFixed(2)
        : 0,
      avg5: avg(5),
      avg20: avg(20),
      ts: tsSec ? new Date(tsSec * 1000).toISOString() : new Date().toISOString(),
      source: "Yahoo Finance (^VIX)",
    };
  },
);
