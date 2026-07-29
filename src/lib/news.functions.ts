import { createServerFn } from "@tanstack/react-start";
import type { NewsItem, Pressure, Confidence } from "./news.server";

export type { NewsItem, Pressure, Confidence };


export type MarketNewsResult = {
  available: boolean;
  items: NewsItem[];
  fetchedAt: string;
  error: string | null;
};

/**
 * High-impact, market-moving headlines only (Fed / macro prints / policy /
 * mega-cap + AI-semi news) from credible financial and official sources.
 * On provider failure this returns `available: false` — never seeded news.
 */
export const getMarketNews = createServerFn({ method: "GET" }).handler(
  async (): Promise<MarketNewsResult> => {
    const { fetchMarketNews } = await import("./news.server");
    try {
      const items = await fetchMarketNews();
      return { available: true, items, fetchedAt: new Date().toISOString(), error: null };
    } catch (e) {
      return {
        available: false,
        items: [],
        fetchedAt: new Date().toISOString(),
        error: e instanceof Error ? e.message : "News provider unavailable",
      };
    }
  },
);
