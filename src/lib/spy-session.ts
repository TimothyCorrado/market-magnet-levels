// Canonical SPY trading-session model (browser-safe types + helpers).
//
// SPY trades in four distinct windows (all America/New_York):
//   REGULAR    09:30–16:00  Mon–Fri
//   EXTENDED   04:00–09:30 and 16:00–20:00  Mon–Fri
//   OVERNIGHT  20:00–04:00  Sun 20:00 → Fri 04:00 (24X / Blue Ocean night tape)
//   CLOSED     Fri 20:00 → Sun 20:00
//
// The dashboard must NEVER present the last regular close as "SPY LIVE" when a
// fresher actual SPY tick exists in an extended or overnight session.

export type SpyTradingSession = "REGULAR" | "EXTENDED" | "OVERNIGHT" | "CLOSED";

export type SpyPriceSource =
  | "SPY_REGULAR"
  | "SPY_EXTENDED"
  | "SPY_OVERNIGHT"
  | "SPY_LAST_CLOSE"
  | "ES_ESTIMATE"
  | "PERP_ESTIMATE"
  | "UNAVAILABLE";

/** What our data provider can and cannot deliver right now. */
export type SpyFeedStatus = {
  /** Primary quote provider for SPY. */
  provider: string;
  /** Does any wired provider publish the 20:00–04:00 ET overnight ATS tape? */
  overnightSupported: boolean;
  /** Did we actually receive an overnight print on this fetch? */
  overnightAvailable: boolean;
  /** Human-readable limitation note. */
  note: string;
};

export type SpyPrice = {
  /** Canonical price to anchor every SPY-derived calculation. */
  price: number | null;
  /** ISO timestamp of the tick behind `price`. */
  ts: string | null;
  source: SpyPriceSource;
  /** True only when `price` is an actual, fresh SPY trade print. */
  live: boolean;
  /** True when `price` came from the SPY tape itself (not a derived estimate). */
  isActualSpyPrice: boolean;
  /** Confidence in `price` as the current SPY reference. */
  confidence: "high" | "medium" | "low" | "none";
  /** Actual SPY tape session the price came from (CLOSED when estimated). */
  session: SpyTradingSession;
  /** Scheduled SPY tape window right now, regardless of data availability. */
  scheduledSession: SpyTradingSession;
  /** True while the SPY overnight ATS session is scheduled open (Sun–Thu 19:00–03:00 CT). */
  overnightSessionOpen: boolean;
  feed: SpyFeedStatus;
  /** Regular-session reference (last official close / current regular price). */
  regularPrice: number | null;
  regularTs: string | null;
  previousClose: number | null;
  /** Change vs. the regular-session reference for the active session. */
  sessionChange: number | null;
  sessionChangePct: number | null;
  sessionHigh: number | null;
  sessionLow: number | null;
  notes: string[];
  fetchedAt: string;
};


const ET = "America/New_York";

/** Day-of-week (0=Sun) and minutes-since-midnight in New York. */
export function etClock(now: Date = new Date()): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ET,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const day = Math.max(0, days.indexOf(get("weekday")));
  const hour = Number(get("hour")) % 24;
  return { day, minutes: hour * 60 + Number(get("minute")) };
}

const OPEN = 9 * 60 + 30;
const CLOSE = 16 * 60;
const EXT_OPEN = 4 * 60;
const NIGHT_OPEN = 20 * 60;

/** Which SPY tape window is scheduled right now. */
export function spyScheduledSession(now: Date = new Date()): SpyTradingSession {
  const { day, minutes } = etClock(now);
  const weekday = day >= 1 && day <= 5;
  if (weekday) {
    if (minutes >= OPEN && minutes < CLOSE) return "REGULAR";
    if (minutes >= EXT_OPEN && minutes < OPEN) return "EXTENDED";
    if (minutes >= CLOSE && minutes < NIGHT_OPEN) return "EXTENDED";
  }
  // Overnight tape: Sun 20:00 → Fri 04:00
  if (day === 0) return minutes >= NIGHT_OPEN ? "OVERNIGHT" : "CLOSED";
  if (day === 6) return "CLOSED";
  if (day === 5) return minutes < EXT_OPEN ? "OVERNIGHT" : "CLOSED";
  return minutes >= NIGHT_OPEN || minutes < EXT_OPEN ? "OVERNIGHT" : "CLOSED";
}

/**
 * Is the SPY overnight ATS session (20:00–04:00 ET, Sun–Thu) scheduled open?
 * This is a *market* fact and is independent of whether our feed can see it.
 */
export function spyOvernightSessionOpen(now: Date = new Date()): boolean {
  const { day, minutes } = etClock(now);
  if (minutes >= NIGHT_OPEN) return day >= 0 && day <= 4; // Sun–Thu evening
  if (minutes < EXT_OPEN) return day >= 1 && day <= 5; // Mon–Fri early morning
  return false;
}


/** Max acceptable quote age for the price to count as an actual live tick. */
export function freshnessWindowMs(session: SpyTradingSession): number {
  if (session === "REGULAR") return 5 * 60_000;
  if (session === "EXTENDED") return 15 * 60_000;
  if (session === "OVERNIGHT") return 30 * 60_000;
  return 0;
}

export function isFreshFor(session: SpyTradingSession, tsMs: number | null | undefined): boolean {
  if (tsMs == null || !isFinite(tsMs)) return false;
  const ms = tsMs > 1e12 ? tsMs : tsMs * 1000;
  const age = Date.now() - ms;
  return age >= -60_000 && age <= freshnessWindowMs(session);
}

export const SESSION_LABEL: Record<SpyTradingSession, string> = {
  REGULAR: "Regular",
  EXTENDED: "Extended",
  OVERNIGHT: "Night",
  CLOSED: "Closed",
};

/** Short badge text, e.g. "SPY LIVE — NIGHT" or "SPY EST — ES/MES". */
export function spyBadge(p: SpyPrice | null | undefined): string {
  if (!p) return "SPY —";
  if (p.source === "UNAVAILABLE" || p.price == null) return "SPY Estimate Unavailable";
  if (p.live) return `SPY LIVE — ${SESSION_LABEL[p.session].toUpperCase()}`;
  if (p.source === "ES_ESTIMATE") return "SPY EST — ES/MES";
  if (p.source === "PERP_ESTIMATE") return "SPY EST — S&P PERP";
  return "SPY — LAST CLOSE";
}


export function sourceLabel(s: SpyPriceSource): string {
  switch (s) {
    case "SPY_REGULAR":
      return "Actual SPY quote (regular session)";
    case "SPY_EXTENDED":
      return "Actual SPY quote (extended hours)";
    case "SPY_OVERNIGHT":
      return "Actual SPY quote (overnight session)";
    case "SPY_LAST_CLOSE":
      return "Last regular-session close (no fresh SPY tick)";
    case "ES_ESTIMATE":
      return "Estimated from ES/MES futures (no fresh SPY tick)";
    case "PERP_ESTIMATE":
      return "Estimated from S&P 24/7 perp (no fresh SPY tick)";
    case "UNAVAILABLE":
      return "No current SPY price could be established from any source";
  }
}

