import { createServerFn } from "@tanstack/react-start";
import { fetchRichQuotes, fetchBars } from "@/lib/yahoo-chart.server";
import { fetchHlPerps } from "@/lib/hyperliquid.server";
import {
  MEGACAPS,
  SECTORS,
  HL_SP500,
  HL_NVDA,
  extractBarFeatures,
  type BarFeatures,
  type Quote,
  type PerpCtx,
} from "@/lib/market-internals";

export type InternalsSnapshot = {
  quotes: Record<string, Quote>;
  features: Record<string, BarFeatures | null>;
  perps: Record<string, PerpCtx>;
  updatedAt: string;
  barsAvailable: boolean;
};

export const fetchInternals = createServerFn({ method: "GET" }).handler(
  async (): Promise<InternalsSnapshot> => {
    const symbols = ["SPY", "QQQ", ...MEGACAPS, ...SECTORS.map((s) => s.symbol)];
    const [quotes, perps] = await Promise.all([
      fetchRichQuotes(symbols) as Promise<Record<string, Quote>>,
      fetchHlPerps([HL_SP500, HL_NVDA]),
    ]);

    // Intraday bars are best-effort enrichment for the sector reversal engine.
    const features: Record<string, BarFeatures | null> = {};
    const barSymbols = [...SECTORS.map((s) => s.symbol), "NVDA"];
    const bars = await Promise.all(barSymbols.map((s) => fetchBars(s, "5m", "2d")));
    barSymbols.forEach((s, i) => {
      const b = bars[i];
      features[s] = b ? extractBarFeatures(b) : null;
    });

    return {
      quotes,
      features,
      perps,
      updatedAt: new Date().toISOString(),
      barsAvailable: Object.values(features).some(Boolean),
    };
  },
);
