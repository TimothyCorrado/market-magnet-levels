import { createServerFn } from "@tanstack/react-start";
import type { EconCalendarResult } from "./econ-types";

/**
 * Verified economic release calendar (BLS / BEA / Federal Reserve).
 * On total provider failure this returns `available: false` with an empty
 * list — never an inferred, recurrence-based or cached-stale schedule.
 */
export const getEconomicCalendar = createServerFn({ method: "GET" }).handler(
  async (): Promise<EconCalendarResult> => {
    const { fetchEconomicCalendar } = await import("./econ-calendar.server");
    try {
      return await fetchEconomicCalendar();
    } catch (e) {
      return {
        available: false,
        partial: true,
        events: [],
        sources: [
          { source: "BLS", ok: false, count: 0, error: "unavailable" },
          { source: "BEA", ok: false, count: 0, error: "unavailable" },
          {
            source: "Federal Reserve",
            ok: false,
            count: 0,
            error: e instanceof Error ? e.message : "unavailable",
          },
        ],
        fetchedAt: new Date().toISOString(),
      };
    }
  },
);
