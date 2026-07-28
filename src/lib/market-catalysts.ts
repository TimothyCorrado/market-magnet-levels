// Market Catalysts engine.
//
// Deterministic, offline scheduled-event calendar for the index complex
// (SPY / SPX / XSP / QQQ / ES / MES). No external API key is required: the
// major macro releases follow published, rule-based schedules (FOMC dated
// calendar, first-Friday payrolls, mid-month CPI, month-end PCE, ...) and the
// mega-cap earnings windows are tracked as scheduled estimates.
//
// ALL wall-clock times are America/Chicago (CT) and DST is resolved through
// Intl, never hardcoded offsets.

import type { EarningsRecord, EarningsTimeStatus } from "./earnings-types";
import { isMegaCap } from "./earnings-types";

const CT = "America/Chicago";

/* ────────────────────────────── time helpers ───────────────────────────── */

type Civil = { y: number; m: number; d: number };

function ctOffsetMinutes(at: Date): number {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    timeZoneName: "shortOffset",
  })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name ?? "");
  if (!m) return -360;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** Build the UTC instant for a CT wall-clock date/time. */
export function ctInstant(c: Civil, hour: number, minute: number): Date {
  const naive = Date.UTC(c.y, c.m - 1, c.d, hour, minute);
  let ts = naive - ctOffsetMinutes(new Date(naive)) * 60_000;
  ts = naive - ctOffsetMinutes(new Date(ts)) * 60_000;
  return new Date(ts);
}

/** Current CT civil date. */
export function ctToday(now: Date = new Date()): Civil {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: CT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [y, m, d] = p.split("-").map(Number);
  return { y, m, d };
}

const civilKey = (c: Civil) => `${c.y}-${String(c.m).padStart(2, "0")}-${String(c.d).padStart(2, "0")}`;
const civilDow = (c: Civil) => new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay();
const isWeekend = (c: Civil) => civilDow(c) === 0 || civilDow(c) === 6;

function addDays(c: Civil, n: number): Civil {
  const d = new Date(Date.UTC(c.y, c.m - 1, c.d + n));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

function nextWeekday(c: Civil): Civil {
  let out = c;
  while (isWeekend(out)) out = addDays(out, 1);
  return out;
}

/** nth (1-based) occurrence of `dow` in the given month. */
function nthDow(y: number, m: number, dow: number, nth: number): Civil {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const day = 1 + ((dow - first + 7) % 7) + (nth - 1) * 7;
  return { y, m, d: day };
}

/** last occurrence of `dow` in the given month. */
function lastDow(y: number, m: number, dow: number): Civil {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return { y, m, d: lastDay - ((last - dow + 7) % 7) };
}

function lastBusinessDay(y: number, m: number): Civil {
  let c: Civil = { y, m, d: new Date(Date.UTC(y, m, 0)).getUTCDate() };
  while (isWeekend(c)) c = addDays(c, -1);
  return c;
}

function nthBusinessDay(y: number, m: number, nth: number): Civil {
  let c: Civil = { y, m, d: 1 };
  let count = 0;
  for (let i = 0; i < 31; i++) {
    if (!isWeekend(c)) {
      count++;
      if (count === nth) return c;
    }
    c = addDays(c, 1);
  }
  return c;
}

/* ────────────────────────────── event model ────────────────────────────── */

export type CatalystCategory =
  | "Federal Reserve"
  | "Inflation"
  | "Employment"
  | "Economy"
  | "Housing"
  | "Treasury"
  | "Earnings";

export type CatalystKind = keyof typeof CATALYST_META;

export type Catalyst = {
  id: string;
  kind: CatalystKind;
  title: string;
  category: CatalystCategory;
  impact: 1 | 2 | 3 | 4 | 5;
  /** UTC instant of the scheduled release. */
  at: Date;
  /** CT civil date of the event. */
  date: Civil;
  /** CT calendar date as ISO YYYY-MM-DD — the ONLY key used to classify Today. */
  dateISO: string;
  /** present for corporate earnings sourced from the live calendar */
  earnings?: {
    ticker: string;
    timeStatus: EarningsTimeStatus;
    sessionLabel: string;
    verifiedAt: string;
    sourceUrl: string;
  };
  /** true → show "A/C ~3:05 PM CT". */
  afterClose: boolean;
  /** the schedule is a published estimate rather than a confirmed timestamp */
  estimated: boolean;
  /** true → the release time is the official published schedule (macro data). */
  official: boolean;
  /** how long the event is considered "live" (minutes). */
  durationMin: number;
  /** shown as the default (market-moving) set rather than behind "Show all". */
  core: boolean;
  source: string;
  description: string;
  spyMove: string;
  qqqMove: string;
  assets: string[];
};


type Meta = {
  category: CatalystCategory;
  impact: 1 | 2 | 3 | 4 | 5;
  description: string;
  spyMove: string;
  qqqMove: string;
  assets?: string[];
};

const INDEX_ASSETS = ["SPY", "SPX", "XSP", "QQQ", "ES", "MES"];
const TECH_ASSETS = ["QQQ", "SPY", "SPX", "ES", "MES"];

export const CATALYST_META = {
  fomc: {
    category: "Federal Reserve",
    impact: 5,
    description: "Federal Reserve interest-rate decision and policy statement.",
    spyMove: "1–2%",
    qqqMove: "1.5–3%",
  },
  powell: {
    category: "Federal Reserve",
    impact: 5,
    description: "Fed Chair press conference. Often larger than the decision itself.",
    spyMove: "0.8–2%",
    qqqMove: "1–2.5%",
  },
  fed_minutes: {
    category: "Federal Reserve",
    impact: 3,
    description: "Minutes of the prior FOMC meeting.",
    spyMove: "0.3–0.7%",
    qqqMove: "0.4–0.9%",
  },
  fed_speaker: {
    category: "Federal Reserve",
    impact: 2,
    description: "Scheduled remarks from a voting Fed official.",
    spyMove: "0.2–0.5%",
    qqqMove: "0.2–0.6%",
  },
  cpi: {
    category: "Inflation",
    impact: 5,
    description: "Consumer Price Index — headline and core inflation.",
    spyMove: "1–2%",
    qqqMove: "1.2–2.5%",
  },
  ppi: {
    category: "Inflation",
    impact: 3,
    description: "Producer Price Index — upstream pipeline inflation.",
    spyMove: "0.3–0.8%",
    qqqMove: "0.4–1%",
  },
  core_pce: {
    category: "Inflation",
    impact: 4,
    description: "Core PCE — the Fed's preferred inflation gauge.",
    spyMove: "0.6–1.2%",
    qqqMove: "0.8–1.5%",
  },
  nfp: {
    category: "Employment",
    impact: 5,
    description: "Nonfarm Payrolls, unemployment rate and average hourly earnings.",
    spyMove: "0.8–1.8%",
    qqqMove: "1–2.2%",
  },
  adp: {
    category: "Employment",
    impact: 2,
    description: "ADP private payrolls — a payrolls preview.",
    spyMove: "0.2–0.5%",
    qqqMove: "0.3–0.6%",
  },
  claims: {
    category: "Employment",
    impact: 2,
    description: "Weekly initial jobless claims.",
    spyMove: "0.2–0.4%",
    qqqMove: "0.2–0.5%",
  },
  gdp: {
    category: "Economy",
    impact: 3,
    description: "Quarterly gross domestic product estimate.",
    spyMove: "0.3–0.8%",
    qqqMove: "0.4–1%",
  },
  retail_sales: {
    category: "Economy",
    impact: 3,
    description: "Retail sales — the consumer demand pulse.",
    spyMove: "0.4–0.9%",
    qqqMove: "0.4–1%",
  },
  ism_mfg: {
    category: "Economy",
    impact: 3,
    description: "ISM Manufacturing PMI.",
    spyMove: "0.3–0.7%",
    qqqMove: "0.3–0.8%",
  },
  ism_svc: {
    category: "Economy",
    impact: 3,
    description: "ISM Services PMI — the larger share of US output.",
    spyMove: "0.4–0.9%",
    qqqMove: "0.4–1%",
  },
  consumer_confidence: {
    category: "Economy",
    impact: 2,
    description: "Conference Board consumer confidence.",
    spyMove: "0.2–0.5%",
    qqqMove: "0.2–0.6%",
  },
  jolts: {
    category: "Economy",
    impact: 2,
    description: "JOLTS job openings — labour-demand slack.",
    spyMove: "0.2–0.5%",
    qqqMove: "0.2–0.6%",
  },
  housing_starts: {
    category: "Housing",
    impact: 2,
    description: "Housing starts and building permits.",
    spyMove: "0.1–0.4%",
    qqqMove: "0.1–0.4%",
  },
  home_sales: {
    category: "Housing",
    impact: 2,
    description: "Existing home sales.",
    spyMove: "0.1–0.4%",
    qqqMove: "0.1–0.4%",
  },
  auction_10y: {
    category: "Treasury",
    impact: 2,
    description: "10-year Treasury note auction. Weak demand pressures duration and equities.",
    spyMove: "0.2–0.6%",
    qqqMove: "0.3–0.7%",
  },
  auction_30y: {
    category: "Treasury",
    impact: 2,
    description: "30-year Treasury bond auction.",
    spyMove: "0.2–0.6%",
    qqqMove: "0.3–0.7%",
  },
  earnings_mega: {
    category: "Earnings",
    impact: 5,
    description: "Mega-cap earnings report. Index-level impact through weight.",
    spyMove: "0.5–1.5%",
    qqqMove: "1–2.5%",
    assets: TECH_ASSETS,
  },
  earnings_large: {
    category: "Earnings",
    impact: 4,
    description: "Large-cap tech earnings report with sector read-through.",
    spyMove: "0.3–0.8%",
    qqqMove: "0.6–1.5%",
    assets: TECH_ASSETS,
  },
} satisfies Record<string, Meta>;

/* ─────────────────────────── schedule generators ───────────────────────── */

/** Published FOMC decision dates (day 2 of each meeting). */
const FOMC_DATES: Record<number, [number, number][]> = {
  2025: [[1, 29], [3, 19], [5, 7], [6, 18], [7, 30], [9, 17], [10, 29], [12, 10]],
  2026: [[1, 28], [3, 18], [4, 29], [6, 17], [7, 29], [9, 16], [10, 28], [12, 9]],
  2027: [[1, 27], [3, 17], [4, 28], [6, 16], [7, 28], [9, 15], [10, 27], [12, 8]],
};

// NOTE: there is intentionally NO static earnings schedule here. Corporate
// earnings dates are retrieved live (see src/lib/earnings.server.ts) and
// converted with `earningsToCatalysts`. Hardcoded / estimated company dates
// are never rendered.


const RELEASE_HOUR = 8;
const RELEASE_MIN = 30;
const CLOSE_HOUR = 15;
const CLOSE_MIN = 5;

/** Kinds that materially move SPY / SPX / XSP / QQQ / ES / MES — the default view. */
const CORE_KINDS: CatalystKind[] = [
  "fomc",
  "powell",
  "fed_minutes",
  "fed_speaker",
  "cpi",
  "ppi",
  "core_pce",
  "nfp",
  "adp",
  "claims",
  "gdp",
  "ism_mfg",
  "ism_svc",
  "retail_sales",
  "jolts",
  "consumer_confidence",
  "auction_10y",
  "auction_30y",
  "earnings_mega",
  "earnings_large",
];

const SOURCE_BY_CATEGORY: Record<CatalystCategory, string> = {
  "Federal Reserve": "Federal Reserve published calendar",
  Inflation: "BLS / BEA release schedule",
  Employment: "BLS / ADP release schedule",
  Economy: "BEA / Census / ISM release schedule",
  Housing: "Census / NAR release schedule",
  Treasury: "US Treasury auction schedule",
  Earnings: "Company investor-relations calendar",
};

/** Minutes an event is treated as "live" / in-progress. */
const DURATION_BY_CATEGORY: Record<CatalystCategory, number> = {
  "Federal Reserve": 45,
  Inflation: 15,
  Employment: 15,
  Economy: 15,
  Housing: 15,
  Treasury: 20,
  Earnings: 30,
};

function make(
  kind: CatalystKind,
  title: string,
  date: Civil,
  hour: number,
  minute: number,
  opts: { afterClose?: boolean; estimated?: boolean; impact?: 1 | 2 | 3 | 4 | 5 } = {},
): Catalyst {
  const meta = CATALYST_META[kind] as Meta;
  const isEarnings = meta.category === "Earnings";
  // Macro releases publish an official scheduled time; earnings are estimated
  // unless a company has confirmed an exact timestamp.
  const estimated = opts.estimated ?? isEarnings;
  const impact = opts.impact ?? meta.impact;
  return {
    id: `${kind}:${civilKey(date)}:${title}`,
    kind,
    title,
    category: meta.category,
    impact,
    at: ctInstant(date, hour, minute),
    date,
    dateISO: civilKey(date),
    afterClose: opts.afterClose ?? false,
    estimated,
    official: !estimated,
    durationMin: DURATION_BY_CATEGORY[meta.category],
    core: CORE_KINDS.includes(kind) && !(kind === "consumer_confidence" && impact < 3),
    source: SOURCE_BY_CATEGORY[meta.category],
    description: meta.description,
    spyMove: meta.spyMove,
    qqqMove: meta.qqqMove,
    assets: meta.assets ?? INDEX_ASSETS,
  };
}


function monthEvents(y: number, m: number): Catalyst[] {
  const out: Catalyst[] = [];
  const rel = (kind: CatalystKind, title: string, date: Civil, impact?: 1 | 2 | 3 | 4 | 5) =>
    out.push(make(kind, title, nextWeekday(date), RELEASE_HOUR, RELEASE_MIN, { impact }));

  // Federal Reserve
  for (const [fm, fd] of FOMC_DATES[y] ?? []) {
    if (fm !== m) continue;
    const date = { y, m: fm, d: fd };
    out.push(make("fomc", "FOMC Decision", date, 13, 0, { estimated: false }));
    out.push(make("powell", "Powell Press Conference", date, 13, 30, { estimated: false }));
    // Minutes land three weeks later at 1:00 PM CT.
    const minutes = addDays(date, 21);
    out.push(make("fed_minutes", "FOMC Minutes", nextWeekday(minutes), 13, 0));
  }

  // Inflation
  const cpi = nextWeekday(nthDow(y, m, 3, 2)); // ~2nd Wednesday
  rel("cpi", "CPI (Headline + Core)", cpi);
  rel("ppi", "PPI", addDays(cpi, 1));
  rel("core_pce", "Core PCE", lastBusinessDay(y, m));

  // Employment
  rel("nfp", "Nonfarm Payrolls (Jobs Report)", nthDow(y, m, 5, 1));
  rel("adp", "ADP Employment", nthDow(y, m, 3, 1));
  for (let n = 1; n <= 5; n++) {
    const th = nthDow(y, m, 4, n);
    if (th.d > new Date(Date.UTC(y, m, 0)).getUTCDate()) break;
    rel("claims", "Initial Jobless Claims", th);
  }

  // Economy
  rel("ism_mfg", "ISM Manufacturing PMI", nthBusinessDay(y, m, 1));
  rel("ism_svc", "ISM Services PMI", nthBusinessDay(y, m, 3));
  rel("retail_sales", "Retail Sales", { y, m, d: 15 });
  rel("gdp", "GDP", lastDow(y, m, 4));
  rel("consumer_confidence", "Consumer Confidence", lastDow(y, m, 2));
  rel("jolts", "JOLTS Job Openings", { y, m, d: 6 });

  // Housing
  rel("housing_starts", "Housing Starts & Permits", { y, m, d: 17 });
  rel("home_sales", "Existing Home Sales", { y, m, d: 22 });

  // Treasury auctions (12:00 PM CT)
  out.push(make("auction_10y", "10-Year Note Auction", nextWeekday({ y, m, d: 11 }), 12, 0));
  out.push(make("auction_30y", "30-Year Bond Auction", nextWeekday({ y, m, d: 12 }), 12, 0));

  // Earnings are NOT generated here — they come from live verified data.


  return out;
}

/* ─────────────────── live earnings → catalyst conversion ───────────────── */

const SESSION_LABEL: Record<EarningsRecord["release_session"], string> = {
  before_open: "Before Market Open",
  after_close: "After Market Close",
  intraday: "During Market Hours",
  unspecified: "Time Not Specified",
};

/**
 * Convert verified live earnings records into catalysts.
 * Records dated before the current CT calendar date are dropped entirely —
 * they never reach Today, Upcoming, or Completed Today.
 */
export function earningsToCatalysts(
  records: EarningsRecord[],
  now: Date = new Date(),
): Catalyst[] {
  const todayISO = civilKey(ctToday(now));
  const out: Catalyst[] = [];

  for (const r of records) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.earnings_date)) continue;
    if (r.earnings_date < todayISO) continue; // past quarter — excluded

    const [y, m, d] = r.earnings_date.split("-").map(Number);
    const date: Civil = { y, m, d };
    const exact = r.time_status === "official_exact" && r.exact_release_time !== null;
    const beforeOpen = r.release_session === "before_open";
    const hour = exact ? 0 : beforeOpen ? 7 : CLOSE_HOUR;
    const minute = exact ? 0 : beforeOpen ? 0 : CLOSE_MIN;

    const c = make(
      isMegaCap(r.ticker) ? "earnings_mega" : "earnings_large",
      `${r.company} Earnings`,
      date,
      hour,
      minute,
      {
        afterClose: !exact && !beforeOpen,
        estimated: !exact,
      },
    );

    out.push({
      ...c,
      id: `earnings:${r.ticker}:${r.earnings_date}`,
      at: exact ? new Date(r.exact_release_time!) : c.at,
      source: `${r.source_name}`,
      earnings: {
        ticker: r.ticker,
        timeStatus: r.time_status,
        sessionLabel: SESSION_LABEL[r.release_session],
        verifiedAt: r.verified_at,
        sourceUrl: r.source_url,
      },
    });
  }
  return out;
}


/** All catalysts from the start of the current month through +2 months. */
export function buildCatalystCalendar(now: Date = new Date()): Catalyst[] {
  const t = ctToday(now);
  const out: Catalyst[] = [];
  for (let i = 0; i <= 2; i++) {
    const d = new Date(Date.UTC(t.y, t.m - 1 + i, 1));
    out.push(...monthEvents(d.getUTCFullYear(), d.getUTCMonth() + 1));
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/* ────────────────────────────── risk scoring ───────────────────────────── */

export type CatalystRisk = "Low" | "Moderate" | "High" | "Very High" | "Extreme";

export const RISK_ICON: Record<CatalystRisk, string> = {
  Low: "🟢",
  Moderate: "🟡",
  High: "🟠",
  "Very High": "🔴",
  Extreme: "🚨",
};

const TIER1: CatalystKind[] = ["fomc", "powell", "cpi", "nfp", "core_pce"];

function isTier1(c: Catalyst): boolean {
  return TIER1.includes(c.kind) || c.kind === "earnings_mega";
}

export type CatalystRiskResult = {
  risk: CatalystRisk;
  /** Short "why" bullets, most important first. */
  reasons: string[];
};

const dayLabel = (c: Catalyst, todayKey: string, tomorrowKey: string): string =>
  civilKey(c.date) === todayKey ? "today" : civilKey(c.date) === tomorrowKey ? "tomorrow" : fmtCatalystDow(c);

export function computeCatalystRisk(
  events: Catalyst[],
  now: Date = new Date(),
): CatalystRiskResult {
  const t = now.getTime();
  const ahead = (h: number) => events.filter((e) => e.at.getTime() >= t && e.at.getTime() - t <= h * 3600_000);
  const within24 = ahead(24);
  const within48 = ahead(48);
  const todayKey = civilKey(ctToday(now));
  const tomorrowKey = civilKey(addDays(ctToday(now), 1));

  const reasons: string[] = [];
  const push = (s: string) => {
    if (!reasons.includes(s)) reasons.push(s);
  };

  // Clustering: two or more top-tier catalysts on the same CT trading day.
  const byDay = new Map<string, Catalyst[]>();
  for (const e of within24.filter(isTier1)) {
    if (e.kind === "powell") continue; // always paired with FOMC — count once
    const k = civilKey(e.date);
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  const cluster = [...byDay.values()].find((list) => list.length >= 2);

  for (const e of within24.filter(isTier1).slice(0, 3)) {
    push(`${e.title} ${dayLabel(e, todayKey, tomorrowKey)}`);
  }

  let risk: CatalystRisk;
  if (cluster) {
    risk = "Extreme";
    const when = dayLabel(cluster[0], todayKey, tomorrowKey);
    const earnings = cluster.filter((e) => e.category === "Earnings");
    const macro = cluster.filter((e) => e.category !== "Earnings");
    if (macro.length > 0 && earnings.length > 0) {
      reasons.unshift(`${macro[0].title} and major earnings ${when}`);
    } else if (earnings.length >= 2) {
      reasons.unshift(`${earnings.length} major earnings ${when}`);
    } else {
      reasons.unshift(`${cluster.length} top-tier catalysts ${when}`);
    }
  } else if (within24.some(isTier1)) {

    risk = "Very High";
  } else if (within24.some((e) => e.impact >= 4)) {
    risk = "High";
    const e = within24.find((x) => x.impact >= 4)!;
    push(`${e.title} ${dayLabel(e, todayKey, tomorrowKey)}`);
  } else if (within24.some((e) => e.impact === 3) || within48.some((e) => e.impact >= 4)) {
    risk = "Moderate";
    const e = within24.find((x) => x.impact === 3) ?? within48.find((x) => x.impact >= 4)!;
    push(`${e.title} ${dayLabel(e, todayKey, tomorrowKey)}`);
  } else {
    risk = "Low";
    push("No major events within 48 hours");
  }

  return { risk, reasons: reasons.slice(0, 4) };
}

/* ─────────────────────── market environment (historical) ────────────────── */

// Deliberately independent of Catalyst Risk. Risk answers "how significant are
// the upcoming events?"; Market Environment answers "how has the market
// historically behaved in an environment like today's?". Educational context
// only — never a directional forecast.

export type MarketEnvironmentLevel =
  | "Calm Trading"
  | "Waiting Mode"
  | "Elevated Volatility"
  | "Post-Event Adjustment"
  | "High Volatility Expected";

export const ENVIRONMENT_ICON: Record<MarketEnvironmentLevel, string> = {
  "Calm Trading": "🟢",
  "Waiting Mode": "🟡",
  "Elevated Volatility": "🟠",
  "Post-Event Adjustment": "🟠",
  "High Volatility Expected": "🔴",
};

export type MarketEnvironment = {
  level: MarketEnvironmentLevel;
  /** One concise, non-directional sentence (max ~2 short lines). */
  note: string;
};

export const ENVIRONMENT_TOOLTIP =
  "This indicator summarizes historical market behavior before similar scheduled event combinations. It is intended for educational context and is not a prediction of future market direction.";

const isMacroTier1 = (c: Catalyst) => TIER1.includes(c.kind);
const isMegaEarnings = (c: Catalyst) => c.kind === "earnings_mega";

/** Human list: "FOMC, Microsoft and Meta". */
function listTitles(events: Catalyst[], max = 3): string {
  const names = events.slice(0, max).map((e) => e.title.replace(/ Earnings$/, ""));
  if (names.length <= 1) return names[0] ?? "scheduled events";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function computeMarketEnvironment(
  events: Catalyst[],
  now: Date = new Date(),
): MarketEnvironment {
  const t = now.getTime();
  const todayISO = civilKey(ctToday(now));
  const tomorrowISO = civilKey(addDays(ctToday(now), 1));

  const today = events.filter((e) => e.dateISO === todayISO);
  const tomorrow = events.filter((e) => e.dateISO === tomorrowISO);

  const remaining = today.filter((e) => catalystStatus(e, now) !== "completed");
  const live = today.filter((e) => catalystStatus(e, now) === "live");
  const done = today.filter((e) => catalystStatus(e, now) === "completed");

  const major = (list: Catalyst[]) => list.filter((e) => isMacroTier1(e) || isMegaEarnings(e));

  const majorRemaining = major(remaining);
  const majorDone = major(done);
  const majorTomorrow = major(tomorrow);

  const soon = majorRemaining.filter((e) => e.at.getTime() - t <= 3 * 3600_000);
  const fomcToday = today.find((e) => e.kind === "fomc");
  const fomcTomorrow = tomorrow.find((e) => e.kind === "fomc");
  const earningsTomorrow = tomorrow.filter(isMegaEarnings);
  const earningsToday = today.filter(isMegaEarnings);

  // 1. A top-tier event is live or imminent today.
  if (live.some((e) => isMacroTier1(e) || isMegaEarnings(e)) || soon.length > 0) {
    const drivers = live.length ? live : soon;
    return {
      level: "High Volatility Expected",
      note: `${listTitles(drivers)} ${drivers.length > 1 ? "have" : "has"} historically produced above-average intraday and overnight volatility once the release window opens.`,
    };
  }

  // 2. A top-tier event lands later today.
  if (majorRemaining.length > 0) {
    const label = fomcToday
      ? "Policy decisions"
      : majorRemaining[0].category === "Earnings"
        ? "Major earnings releases"
        : "Major scheduled data";
    return {
      level: "Elevated Volatility",
      note: `${listTitles(majorRemaining)} ${majorRemaining.length > 1 ? "arrive" : "arrives"} later today. ${label} have historically seen intraday volatility build as the release approaches.`,
    };
  }

  // 3. Top-tier events already cleared today.
  if (majorDone.length > 0) {
    return {
      level: "Post-Event Adjustment",
      note: `Markets have often repriced through the remainder of the session following ${listTitles(majorDone)}, with historically wider ranges and rotation as positioning resets.`,
    };
  }

  // 4. Nothing major left today, but tomorrow is loaded.
  if (majorTomorrow.length > 0) {
    if (fomcTomorrow && earningsTomorrow.length > 0) {
      return {
        level: "Waiting Mode",
        note: `Ahead of FOMC and ${listTitles(earningsTomorrow, 2)} earnings tomorrow, markets have historically traded in narrower ranges with realized volatility subdued and implied volatility elevated.`,
      };
    }
    if (fomcTomorrow) {
      return {
        level: "Waiting Mode",
        note: "Markets have historically traded in narrower ranges ahead of FOMC decisions as participants wait for new policy guidance.",
      };
    }
    if (earningsTomorrow.length >= 2) {
      return {
        level: "Waiting Mode",
        note: `Multiple major earnings tomorrow (${listTitles(earningsTomorrow, 2)}) have historically kept sessions choppier with reduced conviction beforehand.`,
      };
    }
    return {
      level: "Waiting Mode",
      note: `Historically, participants have reduced positioning and traded smaller ranges ahead of ${listTitles(majorTomorrow, 2)} tomorrow.`,
    };
  }

  // 5. Secondary catalysts nearby.
  const secondary = [...remaining, ...tomorrow].filter((e) => e.impact >= 3);
  if (secondary.length > 0) {
    return {
      level: "Waiting Mode",
      note: `With ${listTitles(secondary, 2)} on the near-term calendar, sessions have frequently traded cautiously until the data clears.`,
    };
  }

  // 6. Quiet calendar. Note any earnings already behind us today.
  if (earningsToday.length > 0) {
    return {
      level: "Post-Event Adjustment",
      note: "With today's major reports behind the market, sessions have historically settled into price discovery rather than trend continuation.",
    };
  }
  return {
    level: "Calm Trading",
    note: "No major scheduled catalysts nearby. Quiet calendars have historically produced narrower, more range-bound sessions.",
  };
}


/* ──────────────────────── expected volatility ──────────────────────────── */

export type ExpectedVolatility = {
  /** 1–5 stars for the combined 24h event environment. */
  spy: number;
  qqq: number;
  spyRange: string;
  qqqRange: string;
  drivers: string[];
};

/**
 * Estimate the volatility environment for the next 24h. Historical event-day
 * ranges are educational estimates, never predictions, and are never summed —
 * the dominant event sets the base and clustering adds at most one star.
 */
export function computeExpectedVolatility(
  events: Catalyst[],
  now: Date = new Date(),
): ExpectedVolatility {
  const t = now.getTime();
  const within24 = events.filter((e) => e.at.getTime() >= t && e.at.getTime() - t <= 24 * 3600_000);
  if (within24.length === 0) {
    return { spy: 1, qqq: 1, spyRange: "0.3–0.6%", qqqRange: "0.4–0.8%", drivers: ["No scheduled catalysts"] };
  }
  const sorted = [...within24].sort((a, b) => b.impact - a.impact);
  const lead = sorted[0];
  const majors = within24.filter((e) => e.impact >= 4 && e.kind !== "powell").length;
  const bump = majors >= 2 ? 1 : 0;
  const techTilt = within24.some((e) => e.category === "Earnings" && e.impact >= 4) ? 1 : 0;

  const spy = Math.max(1, Math.min(5, lead.impact + bump));
  const qqq = Math.max(1, Math.min(5, lead.impact + bump + techTilt));

  return {
    spy,
    qqq,
    spyRange: lead.spyMove,
    qqqRange: lead.qqqMove,
    drivers: sorted.slice(0, 3).map((e) => e.title),
  };
}

/* ─────────────────────────────── selection ─────────────────────────────── */

export type CatalystStatus = "upcoming" | "live" | "completed";

export function catalystStatus(c: Catalyst, now: Date = new Date()): CatalystStatus {
  const t = now.getTime();
  const start = c.at.getTime();
  if (t < start) return "upcoming";
  if (t < start + c.durationMin * 60_000) return "live";
  return "completed";
}

export type CatalystView = {
  risk: CatalystRisk;
  riskReasons: string[];
  environment: MarketEnvironment;

  volatility: ExpectedVolatility;
  /** every event in scope (post-filter) — used by the Trade Timing engine */
  allEvents: Catalyst[];
  todayUpcoming: Catalyst[];
  todayCompleted: Catalyst[];
  upcoming: Catalyst[];
  /** number of non-core events hidden by the default market-moving filter */
  hiddenCount: number;
  lastUpdated: Date;
  todayISO: string;
  /** dev-only classification trace for earnings rows */
  debug: {
    ticker: string;
    title: string;
    sourceDate: string;
    ctDate: string;
    classification: "Today" | "Upcoming" | "Completed" | "Excluded";
    source: string;
    status: string;
  }[];
};

export function buildCatalystView(
  now: Date = new Date(),
  opts: {
    showAll?: boolean;
    all?: Catalyst[];
    /** live, verified earnings catalysts (never static) */
    earnings?: Catalyst[];
  } = {},
): CatalystView {
  const todayISO = civilKey(ctToday(now));
  const macro = opts.all ?? buildCatalystCalendar(now);
  // Strict CT calendar-date gate: anything dated before today is excluded
  // outright — it can never reach Today, Upcoming, or Completed Today.
  const every = [...macro, ...(opts.earnings ?? [])].filter((e) => e.dateISO >= todayISO);
  const events = opts.showAll ? every : every.filter((e) => e.core);
  const t = now.getTime();

  const todays = events.filter((e) => e.dateISO === todayISO);
  // "live" events stay in the Today list (rendered as Now) until they complete.
  const todayUpcoming = todays
    .filter((e) => catalystStatus(e, now) !== "completed")
    .sort((a, b) => a.at.getTime() - b.at.getTime() || b.impact - a.impact);
  const todayCompleted = todays
    .filter((e) => catalystStatus(e, now) === "completed")
    .sort((a, b) => b.at.getTime() - a.at.getTime());

  // Strictly later CT dates. Proximity is never used: an event tomorrow stays
  // in Upcoming even when it is under 24 hours away.
  const minImpact = opts.showAll ? 1 : 4;
  const upcoming = events
    .filter((e) => e.dateISO > todayISO && e.impact >= minImpact)
    .sort((a, b) => a.at.getTime() - b.at.getTime() || b.impact - a.impact)
    .slice(0, 5);

  const { risk, reasons } = computeCatalystRisk(events, now);

  const debug = (opts.earnings ?? []).map((e) => ({
    ticker: e.earnings?.ticker ?? "—",
    title: e.title,
    sourceDate: e.dateISO,
    ctDate: e.dateISO,
    classification:
      e.dateISO < todayISO
        ? ("Excluded" as const)
        : e.dateISO > todayISO
          ? ("Upcoming" as const)
          : catalystStatus(e, now) === "completed"
            ? ("Completed" as const)
            : ("Today" as const),
    source: e.source,
    status: e.earnings?.timeStatus ?? (e.official ? "official_session" : "estimated_date"),
  }));

  return {
    risk,
    riskReasons: reasons,
    environment: computeMarketEnvironment(events, now),
    volatility: computeExpectedVolatility(events, now),
    allEvents: events,

    todayUpcoming,
    todayCompleted,
    upcoming,
    hiddenCount: every.filter((e) => !e.core && e.at.getTime() >= t).length,
    lastUpdated: now,
    todayISO,
    debug,
  };
}



/* ─────────────────────────────── formatting ────────────────────────────── */

function clockCT(at: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at);
}

/** Compact row label, e.g. "1:00 PM CT" or "A/C ~3:05 PM". */
export function fmtCatalystTime(c: Catalyst): string {
  if (c.afterClose) return `A/C ~${clockCT(c.at)}`;
  return `${clockCT(c.at)} CT`;
}

/** Long, explicit label used inside tooltips. */
export function fmtCatalystTimeLong(c: Catalyst): string {
  if (c.afterClose) return `After Close (Estimated) ~${clockCT(c.at)} CT`;
  return `${clockCT(c.at)} CT${c.official ? " (official)" : " (estimated)"}`;
}

export function fmtCatalystDow(c: Catalyst): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: CT, weekday: "short" }).format(c.at);
}

export function countdown(c: Catalyst, now: Date = new Date()): string {
  const status = catalystStatus(c, now);
  if (status === "live") return "Now";
  if (status === "completed") return "Completed";
  const mins = Math.floor((c.at.getTime() - now.getTime()) / 60_000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${Math.max(m, 0)}m`;
}


export function impactStars(n: number): string {
  return "★".repeat(n) + "☆".repeat(5 - n);
}

export function impactTone(n: number): string {
  switch (n) {
    case 5:
      return "text-rose-400";
    case 4:
      return "text-orange-400";
    case 3:
      return "text-amber-300";
    case 2:
      return "text-sky-400";
    default:
      return "text-muted-foreground";
  }
}

export function impactDot(n: number): string {
  if (n >= 5) return "🔴";
  if (n === 4) return "🟠";
  if (n === 3) return "🟡";
  if (n === 2) return "🔵";
  return "⚪";
}
