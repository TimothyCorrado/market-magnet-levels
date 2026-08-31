// Verified economic-calendar types. Client-safe (no network code).
//
// Every macro catalyst rendered by the dashboard MUST originate from one of
// these verified objects. Dates are never inferred from recurrence patterns.

export type EconEventKind =
  | "fomc"
  | "powell"
  | "fed_minutes"
  | "cpi"
  | "ppi"
  | "core_pce"
  | "nfp"
  | "jolts"
  | "gdp";

export type EconSource = "BLS" | "BEA" | "Federal Reserve";

export type VerifiedEconEvent = {
  id: string;
  eventName: string;
  eventType: string;
  kind: EconEventKind;
  /** Official calendar date in the source's timezone (YYYY-MM-DD). */
  officialDate: string;
  /** Official release clock time as published, e.g. "8:30 AM ET". */
  officialTime: string;
  /** IANA timezone the official time is published in. */
  timezone: string;
  /** Exact UTC instant of the release (ISO). Converted from officialDate/Time. */
  at: string;
  source: EconSource;
  sourceUrl: string;
  verified: boolean;
  lastVerifiedAt: string;
  confidence: "high" | "medium" | "low";
  note?: string;
};

export type EconSourceStatus = {
  source: EconSource;
  ok: boolean;
  count: number;
  error: string | null;
};

export type EconCalendarResult = {
  /** true when at least one official source responded with events */
  available: boolean;
  /** true when one or more official sources failed */
  partial: boolean;
  events: VerifiedEconEvent[];
  sources: EconSourceStatus[];
  fetchedAt: string;
};
