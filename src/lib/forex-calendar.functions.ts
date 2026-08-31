import { createServerFn } from "@tanstack/react-start";
import type { ForexCalendarResult } from "./forex-calendar-types";

/**
 * Canonical economic calendar for the Market Catalysts card.
 * On total provider failure this returns `available: false` with an empty
 * list — never an inferred, recurrence-based or AI-generated schedule.
 */
export const getForexCalendar = createServerFn({ method: "GET" }).handler(
  async (): Promise<ForexCalendarResult> => {
    const { fetchForexCalendar } = await import("./forex-calendar.server");
    try {
      return await fetchForexCalendar();
    } catch (e) {
      return {
        available: false,
        provider: null,
        events: [],
        fetchedAt: new Date().toISOString(),
        validationUnavailable: true,
        error: e instanceof Error ? e.message : "Economic calendar temporarily unavailable",
      };
    }
  },
);
