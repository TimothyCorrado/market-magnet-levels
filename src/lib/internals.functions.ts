import { createServerFn } from "@tanstack/react-start";
import { fetchRichQuotes, fetchBars } from "@/lib/yahoo-chart.server";
import {
  MEGACAPS,
  SECTORS,
  extractBarFeatures,
  type BarFeatures,
  type Quote,
} from "@/lib/market-internals";

export type InternalsSnapshot = {
  quotes: Record<string, Quote>;
  features: Record<string, BarFeatures | null>;
  updatedAt: string;
  barsAvailable: boolean;
};

export const fetchInternals = createServerFn({ method: "GET" }).handler(
  async (): Promise<InternalsSnapshot> => {
    const symbols = ["SPY", "QQQ", ...MEGACAPS, ...SECTORS.map((s) => s.symbol)];
    const quotes = (await fetchRichQuotes(symbols)) as Record<string, Quote>;

    // Intraday bars are best-effort enrichment for the sector reversal engine.
    const features: Record<string, BarFeatures | null> = {};
    const bars = await Promise.all(SECTORS.map((s) => fetchBars(s.symbol, "5m", "2d")));
    SECTORS.forEach((s, i) => {
      const b = bars[i];
      features[s.symbol] = b ? extractBarFeatures(b) : null;
    });

    return {
      quotes,
      features,
      updatedAt: new Date().toISOString(),
      barsAvailable: Object.values(features).some(Boolean),
    };
  },
);
