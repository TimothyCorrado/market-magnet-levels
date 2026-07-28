import { createServerFn } from "@tanstack/react-start";
import type { EarningsRecord } from "./earnings.server";

export type EarningsCalendarResult = {
  available: boolean;
  records: EarningsRecord[];
  fetchedAt: string;
  error: string | null;
};

/**
 * Live earnings calendar for the index-moving mega/large caps.
 * On provider failure this returns `available: false` with an empty list —
 * never a fallback, seeded, or estimated company schedule.
 */
export const getEarningsCalendar = createServerFn({ method: "GET" }).handler(
  async (): Promise<EarningsCalendarResult> => {
    const { fetchEarningsCalendar } = await import("./earnings.server");
    try {
      const records = await fetchEarningsCalendar();
      return { available: true, records, fetchedAt: new Date().toISOString(), error: null };
    } catch (e) {
      return {
        available: false,
        records: [],
        fetchedAt: new Date().toISOString(),
        error: e instanceof Error ? e.message : "Earnings provider unavailable",
      };
    }
  },
);
