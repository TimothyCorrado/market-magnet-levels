// Session awareness for SPY Market Internals.
//
// Everything here is evaluated in America/Chicago (CT) so the dashboard can
// tell LIVE data apart from LAST CASH SESSION data.

export type CashSession = "OPEN" | "PREMARKET" | "AFTER_HOURS" | "CLOSED" | "WEEKEND";
export type FuturesSession = "OPEN" | "BREAK" | "CLOSED";

export type SessionState = {
  /** U.S. regular cash equity session status. */
  cash: CashSession;
  /** True only during the 8:30–15:00 CT regular session. */
  cashLive: boolean;
  /** CME Globex (ES/MES) status. */
  futures: FuturesSession;
  futuresLive: boolean;
  /** Weekend mode: Saturday, or Sunday before Globex reopens. */
  weekend: boolean;
  /** Short label, e.g. "Cash market closed — weekend". */
  label: string;
  /** Which feed carries the most confirmation weight right now. */
  primaryFeed: "CASH" | "ES" | "PERP";
  /** CT day-of-week 0..6 and minutes since CT midnight (for debugging/tests). */
  ctDay: number;
  ctMinutes: number;
  evaluatedAt: string;
};

const CT = "America/Chicago";

/** Day-of-week (0=Sun) and minutes-since-midnight in Chicago for a given instant. */
export function ctClock(now: Date = new Date()): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const day = Math.max(0, days.indexOf(get("weekday")));
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return { day, minutes: hour * 60 + minute };
}

const RTH_OPEN = 8 * 60 + 30; // 08:30 CT
const RTH_CLOSE = 15 * 60; // 15:00 CT
const PRE_OPEN = 3 * 60; // 03:00 CT
const AH_CLOSE = 19 * 60; // 19:00 CT
const GLOBEX_OPEN = 17 * 60; // 17:00 CT
const GLOBEX_BREAK = 16 * 60; // 16:00 CT

export function getSessionState(now: Date = new Date()): SessionState {
  const { day, minutes } = ctClock(now);
  const weekday = day >= 1 && day <= 5;

  // ---- cash equities
  let cash: CashSession;
  if (!weekday) cash = "WEEKEND";
  else if (minutes >= RTH_OPEN && minutes < RTH_CLOSE) cash = "OPEN";
  else if (minutes >= PRE_OPEN && minutes < RTH_OPEN) cash = "PREMARKET";
  else if (minutes >= RTH_CLOSE && minutes < AH_CLOSE) cash = "AFTER_HOURS";
  else cash = "CLOSED";

  // ---- CME Globex: Sun 17:00 CT → Fri 16:00 CT, daily break 16:00–17:00
  let futures: FuturesSession;
  if (day === 6) futures = "CLOSED";
  else if (day === 0) futures = minutes >= GLOBEX_OPEN ? "OPEN" : "CLOSED";
  else if (day === 5) futures = minutes < GLOBEX_BREAK ? "OPEN" : "CLOSED";
  else futures = minutes >= GLOBEX_BREAK && minutes < GLOBEX_OPEN ? "BREAK" : "OPEN";

  const weekend = day === 6 || (day === 0 && futures !== "OPEN") || (day === 5 && futures === "CLOSED" && cash === "CLOSED");
  const cashLive = cash === "OPEN";
  const futuresLive = futures === "OPEN";

  const label =
    cash === "OPEN"
      ? "Cash market open"
      : cash === "PREMARKET"
        ? "Cash market closed — premarket"
        : cash === "AFTER_HOURS"
          ? "Cash market closed — after hours"
          : cash === "WEEKEND"
            ? "Cash market closed — weekend"
            : "Cash market closed";

  return {
    cash,
    cashLive,
    futures,
    futuresLive,
    weekend: day === 6 || day === 0 ? true : weekend,
    label,
    primaryFeed: cashLive ? "CASH" : futuresLive ? "ES" : "PERP",
    ctDay: day,
    ctMinutes: minutes,
    evaluatedAt: now.toISOString(),
  };
}

/** True when a quote timestamp is recent enough to be treated as live. */
export function isFreshQuote(tsMs: number | null | undefined, maxAgeMs = 10 * 60_000): boolean {
  if (tsMs == null || !isFinite(tsMs)) return false;
  const age = Date.now() - (tsMs > 1e12 ? tsMs : tsMs * 1000);
  return age >= 0 && age <= maxAgeMs;
}
