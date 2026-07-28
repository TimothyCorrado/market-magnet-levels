// Client-safe earnings types + tracked universe (no network code here).

export type EarningsTimeStatus =
  | "official_exact"
  | "official_session"
  | "estimated_date"
  | "estimated_session";

export type EarningsRecord = {
  company: string;
  ticker: string;
  /** ISO YYYY-MM-DD in America/Chicago — the only date used for classification. */
  earnings_date: string;
  release_session: "before_open" | "after_close" | "intraday" | "unspecified";
  /** ISO instant, only when the provider reports a confirmed clock time. */
  exact_release_time: string | null;
  time_status: EarningsTimeStatus;
  source_name: string;
  source_url: string;
  verified_at: string;
  is_official: boolean;
  /** dedupe key component: fiscal-quarter bucket derived from the date */
  fiscal_quarter: string;
};

/** Companies whose reports can move SPY / SPX / XSP / QQQ / ES / MES. */
export const TRACKED_EARNINGS: { ticker: string; company: string }[] = [
  { ticker: "MSFT", company: "Microsoft" },
  { ticker: "AAPL", company: "Apple" },
  { ticker: "NVDA", company: "NVIDIA" },
  { ticker: "AMZN", company: "Amazon" },
  { ticker: "META", company: "Meta" },
  { ticker: "GOOGL", company: "Alphabet" },
  { ticker: "TSLA", company: "Tesla" },
  { ticker: "AMD", company: "AMD" },
  { ticker: "AVGO", company: "Broadcom" },
  { ticker: "NFLX", company: "Netflix" },
  { ticker: "TSM", company: "TSMC" },
];

const MEGA_CAPS = new Set(["MSFT", "AAPL", "NVDA", "AMZN", "META", "GOOGL", "TSLA"]);
export const isMegaCap = (ticker: string) => MEGA_CAPS.has(ticker);

/**
 * Deduplicate by ticker + fiscal quarter, preferring official records and then
 * the newest verification timestamp. Replaces rather than merges.
 */
export function dedupeEarnings(records: EarningsRecord[]): EarningsRecord[] {
  const best = new Map<string, EarningsRecord>();
  for (const r of records) {
    const key = `${r.ticker}:${r.fiscal_quarter}`;
    const prev = best.get(key);
    if (
      !prev ||
      (r.is_official && !prev.is_official) ||
      (r.is_official === prev.is_official && r.verified_at > prev.verified_at)
    ) {
      best.set(key, r);
    }
  }
  return [...best.values()].sort((a, b) => a.earnings_date.localeCompare(b.earnings_date));
}
