// Forex-style economic calendar types. Client-safe (no network code).
//
// This feed is the SINGLE source of truth for scheduled macroeconomic events.
// Dates/times are NEVER inferred, recurred, or recomputed by the app — the
// calendar provider decides when an event occurs.

export type ForexImpact = "High" | "Medium" | "Low";

/** Secondary validation against the official government schedule. */
export type ForexVerification = "verified" | "conflict" | "unchecked";

export type ForexEvent = {
  id: string;
  /** Event name exactly as published by the calendar. */
  title: string;
  /** ISO-4217 currency of the release (we display USD only). */
  currency: string;
  /** Exact UTC instant of the release, straight from the feed. */
  at: string;
  impact: ForexImpact;
  previous: string | null;
  forecast: string | null;
  actual: string | null;
  provider: string;
  sourceUrl: string;
  verification: ForexVerification;
  verificationNote?: string;
};

export type ForexCalendarResult = {
  /** false → show "Economic calendar temporarily unavailable." (never a fallback schedule) */
  available: boolean;
  provider: string | null;
  events: ForexEvent[];
  fetchedAt: string;
  /** true when the optional official cross-check could not run */
  validationUnavailable: boolean;
  error?: string;
};
