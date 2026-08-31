import { createServerFn } from "@tanstack/react-start";
import { fetchRichQuotes, fetchBars } from "@/lib/yahoo-chart.server";
import { fetchHlPerps } from "@/lib/hyperliquid.server";
import { MOVER_UNIVERSE } from "@/lib/top-movers";
import {
  MEGACAPS,
  SECTORS,
  HL_SP500,
  HL_NVDA,
  extractBarFeatures,
  extractDailyBars,
  type BarFeatures,
  type DailyBar,
  type Quote,
  type PerpCtx,
} from "@/lib/market-internals";

export type InternalsSnapshot = {
  quotes: Record<string, Quote>;
  features: Record<string, BarFeatures | null>;
  daily: Record<string, DailyBar[]>;
  perps: Record<string, PerpCtx>;
  updatedAt: string;
  barsAvailable: boolean;
};

export const fetchInternals = createServerFn({ method: "GET" }).handler(
  async (): Promise<InternalsSnapshot> => {
    const symbols = Array.from(
      new Set(["SPY", "QQQ", ...MEGACAPS, ...MOVER_UNIVERSE, ...SECTORS.map((s) => s.symbol)]),
    );
    const [quotes, perps] = await Promise.all([
      fetchRichQuotes(symbols) as Promise<Record<string, Quote>>,
      fetchHlPerps([HL_SP500, HL_NVDA]),
    ]);

    // Intraday bars confirm reactions; daily bars build the time-based levels.
    const watched = [...SECTORS.map((s) => s.symbol), "NVDA"];
    const features: Record<string, BarFeatures | null> = {};
    const daily: Record<string, DailyBar[]> = {};

    const intraday = await Promise.all(watched.map((s) => fetchBars(s, "5m", "2d")));
    watched.forEach((s, i) => {
      features[s] = intraday[i] ? extractBarFeatures(intraday[i]!) : null;
    });

    const dailyBars = await Promise.all(watched.map((s) => fetchBars(s, "1d", "6mo")));
    watched.forEach((s, i) => {
      const b = dailyBars[i];
      if (b) daily[s] = extractDailyBars(b);
    });

    return {
      quotes,
      features,
      daily,
      perps,
      updatedAt: new Date().toISOString(),
      barsAvailable: Object.values(daily).some((d) => d.length > 0),
    };
  },
);

