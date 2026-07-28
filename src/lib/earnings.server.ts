// Live earnings-calendar retrieval (server-only).
//
// There is NO static/mock/fallback earnings schedule anywhere in this app.
// Dates come from the live provider; when the provider fails we surface an
// explicit "unavailable" state rather than inventing company dates.

const CT = "America/Chicago";

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
};

let session: { cookie: string; crumb: string; ts: number } | null = null;
const SESSION_TTL = 30 * 60_000;

async function getSession(): Promise<{ cookie: string; crumb: string }> {
  if (session && Date.now() - session.ts < SESSION_TTL) return session;
  const cRes = await fetch("https://fc.yahoo.com/", { headers: BROWSER_HEADERS });
  const setCookie = cRes.headers.get("set-cookie") ?? "";
  const cookie = setCookie
    .split(",")
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
  if (!cookie) throw new Error("Yahoo cookie missing");
  const crRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { ...BROWSER_HEADERS, Cookie: cookie },
  });
  if (!crRes.ok) throw new Error(`Yahoo crumb HTTP ${crRes.status}`);
  const crumb = (await crRes.text()).trim();
  if (!crumb) throw new Error("Yahoo crumb empty");
  session = { cookie, crumb, ts: Date.now() };
  return session;
}

/* ───────────────────────────── record model ────────────────────────────── */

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

function ctDateISO(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: CT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function ctMinutes(at: Date): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const h = Number(p.find((x) => x.type === "hour")?.value ?? 0);
  const m = Number(p.find((x) => x.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

function quarterOf(dateISO: string): string {
  const [y, m] = dateISO.split("-").map(Number);
  return `${y}Q${Math.floor((m - 1) / 3) + 1}`;
}

/**
 * Fetch verified earnings dates for the tracked index-moving companies.
 * Throws when the provider is unreachable — callers must surface the
 * "unavailable" state instead of substituting estimates.
 */
export async function fetchEarningsCalendar(): Promise<EarningsRecord[]> {
  const s = await getSession();
  const symbols = TRACKED_EARNINGS.map((t) => t.ticker).join(",");
  const url =
    `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols)}` +
    `&fields=earningsTimestamp,earningsTimestampStart,earningsTimestampEnd,isEarningsDateEstimate,shortName` +
    `&crumb=${encodeURIComponent(s.crumb)}`;

  const res = await fetch(url, { headers: { ...BROWSER_HEADERS, Cookie: s.cookie } });
  if (!res.ok) {
    session = null;
    throw new Error(`Earnings provider HTTP ${res.status}`);
  }
  const json: any = await res.json();
  const rows: any[] = json?.quoteResponse?.result ?? [];
  if (rows.length === 0) throw new Error("Earnings provider returned no records");

  const verified_at = new Date().toISOString();
  const out: EarningsRecord[] = [];

  for (const row of rows) {
    const meta = TRACKED_EARNINGS.find((t) => t.ticker === row?.symbol);
    if (!meta) continue;
    const startSec: number | undefined = row?.earningsTimestampStart ?? row?.earningsTimestamp;
    if (!startSec) continue;
    const endSec: number = row?.earningsTimestampEnd ?? startSec;
    const at = new Date(startSec * 1000);
    if (!isFinite(at.getTime())) continue;

    const isEstimate = row?.isEarningsDateEstimate === true;
    // A confirmed clock time is one where the provider reports an exact
    // instant (start === end) and does not flag the date as an estimate.
    const exact = !isEstimate && startSec === endSec;
    const mins = ctMinutes(at);
    const session_: EarningsRecord["release_session"] =
      mins >= 15 * 60 || mins < 4 * 60
        ? "after_close"
        : mins <= 8 * 60 + 30
          ? "before_open"
          : exact
            ? "intraday"
            : "unspecified";

    out.push({
      company: meta.company,
      ticker: meta.ticker,
      earnings_date: ctDateISO(at),
      release_session: session_,
      exact_release_time: exact ? at.toISOString() : null,
      time_status: isEstimate
        ? exact
          ? "estimated_session"
          : "estimated_date"
        : exact
          ? "official_exact"
          : "official_session",
      source_name: "Yahoo Finance earnings calendar",
      source_url: `https://finance.yahoo.com/quote/${meta.ticker}`,
      verified_at,
      is_official: !isEstimate,
      fiscal_quarter: quarterOf(ctDateISO(at)),
    });
  }

  if (out.length === 0) throw new Error("Earnings provider returned no usable dates");
  return dedupeEarnings(out);
}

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
