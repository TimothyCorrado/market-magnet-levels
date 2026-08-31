// Forex-style economic calendar (primary, canonical source of scheduled macro
// events for the Market Catalysts card).
//
// PRIMARY  : TradingView economic calendar feed (US events, impact ratings,
//            previous / forecast / actual values, exact UTC timestamps).
// FALLBACK : Forex Factory weekly JSON feed (USD events, High/Medium/Low).
//
// The app NEVER computes, recurs, or shifts an event date. Whatever the feed
// publishes is what is displayed. If both providers fail we return
// `available: false` and the UI shows "Economic calendar temporarily
// unavailable" — an empty calendar is preferable to an invented one.
//
// The official BLS / BEA / Federal Reserve schedule is used ONLY as an
// optional secondary validation layer for CPI / Core PCE / NFP / FOMC. It can
// mark an event "verified" or "conflict"; it can never add, move, or duplicate
// an event.

import type { ForexCalendarResult, ForexEvent, ForexImpact } from "./forex-calendar-types";

const UA = "Mozilla/5.0 (compatible; MarketCatalystsBot/1.0; +https://lovable.dev)";

const TV_URL = "https://economic-calendar.tradingview.com/events";
const TV_HOME = "https://www.tradingview.com/economic-calendar/";
const FF_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const FF_HOME = "https://www.forexfactory.com/calendar";

/** Events promoted to HIGH regardless of the feed's own rating (SPY-critical). */
const SPY_CRITICAL =
  /(\bcpi\b|consumer price|core pce|\bpce\b|personal income|non.?farm payroll|employment situation|unemployment rate|average hourly earnings|\bppi\b|producer price|fomc|federal funds|interest rate decision|fed (chair|press conference)|powell|\bgdp\b|retail sales|ism (manufacturing|services|non-manufacturing) pmi)/i;

/** Feed rows we always drop — noise for an equity-index dashboard. */
const NOISE =
  /(crude oil|gasoline|natural gas|api |eia |mba |baker hughes|redbook|cattle|ipc |bond auction .*bill|treasury bill)/i;

function fmtValue(v: unknown, unit?: string | null, scale?: string | null): string | null {
  if (v === null || v === undefined || v === "") return null;
  const num = typeof v === "number" ? v : Number(v);
  const body = Number.isFinite(num) ? String(num) : String(v);
  return `${body}${scale ?? ""}${unit ?? ""}`;
}

/* ─────────────────────────── primary: TradingView ──────────────────────── */

type TvEvent = {
  id?: string;
  title?: string;
  indicator?: string;
  country?: string;
  date?: string;
  importance?: number;
  actual?: number | null;
  previous?: number | null;
  forecast?: number | null;
  unit?: string | null;
  scale?: string | null;
  period?: string | null;
};

async function fetchTradingView(from: Date, to: Date): Promise<ForexEvent[]> {
  const url = `${TV_URL}?from=${from.toISOString()}&to=${to.toISOString()}&countries=US`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Origin: "https://www.tradingview.com", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`TradingView calendar responded ${res.status}`);
  const json = (await res.json()) as { status?: string; result?: TvEvent[] };
  const rows = json.result ?? [];
  if (rows.length === 0) throw new Error("TradingView calendar returned no events");

  const out: ForexEvent[] = [];
  for (const r of rows) {
    const title = (r.title ?? r.indicator ?? "").trim();
    const at = r.date ? new Date(r.date) : null;
    if (!title || !at || Number.isNaN(at.getTime())) continue;
    if (NOISE.test(title)) continue;

    const rated: ForexImpact = r.importance === undefined || r.importance === null
      ? "Low"
      : r.importance >= 1
        ? "High"
        : r.importance === 0
          ? "Medium"
          : "Low";
    const impact: ForexImpact = SPY_CRITICAL.test(title) ? "High" : rated;

    out.push({
      id: `tv:${r.id ?? `${title}:${at.toISOString()}`}`,
      title: r.period ? `${title} (${r.period})` : title,
      currency: "USD",
      at: at.toISOString(),
      impact,
      previous: fmtValue(r.previous, r.unit, r.scale),
      forecast: fmtValue(r.forecast, r.unit, r.scale),
      actual: fmtValue(r.actual, r.unit, r.scale),
      provider: "Forex Calendar (TradingView)",
      sourceUrl: TV_HOME,
      verification: "unchecked",
    });
  }
  return out;
}

/* ─────────────────────── fallback: Forex Factory feed ──────────────────── */

type FfEvent = {
  title?: string;
  country?: string;
  date?: string;
  impact?: string;
  forecast?: string;
  previous?: string;
};

async function fetchForexFactory(): Promise<ForexEvent[]> {
  const res = await fetch(FF_URL, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Forex Factory feed responded ${res.status}`);
  const rows = (await res.json()) as FfEvent[];

  const out: ForexEvent[] = [];
  for (const r of rows ?? []) {
    if ((r.country ?? "").toUpperCase() !== "USD") continue;
    const title = (r.title ?? "").trim();
    const at = r.date ? new Date(r.date) : null;
    if (!title || !at || Number.isNaN(at.getTime())) continue;
    if (NOISE.test(title)) continue;

    // Forex Factory colour ratings: red → High, orange → Medium, yellow → Low.
    const raw = (r.impact ?? "").toLowerCase();
    if (raw === "holiday") continue;
    const rated: ForexImpact = raw === "high" ? "High" : raw === "medium" ? "Medium" : "Low";

    out.push({
      id: `ff:${title}:${at.toISOString()}`,
      title,
      currency: "USD",
      at: at.toISOString(),
      impact: SPY_CRITICAL.test(title) ? "High" : rated,
      previous: r.previous || null,
      forecast: r.forecast || null,
      actual: null,
      provider: "Forex Calendar (Forex Factory)",
      sourceUrl: FF_HOME,
      verification: "unchecked",
    });
  }
  if (out.length === 0) throw new Error("Forex Factory feed returned no USD events");
  return out;
}

/* ───────────────── optional secondary validation (never authoritative) ──── */

const KEY_KIND: { test: RegExp; kind: string }[] = [
  { test: /core pce|personal income|\bpce\b/i, kind: "core_pce" },
  { test: /\bcpi\b|consumer price/i, kind: "cpi" },
  { test: /non.?farm payroll|employment situation/i, kind: "nfp" },
  { test: /fomc|federal funds|interest rate decision/i, kind: "fomc" },
];

const dayKey = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));

async function crossCheck(events: ForexEvent[]): Promise<boolean> {
  const { fetchEconomicCalendar } = await import("./econ-calendar.server");
  const official = await fetchEconomicCalendar();
  if (!official.available) return false;

  const byKind = new Map<string, string[]>();
  for (const e of official.events) {
    byKind.set(e.kind, [...(byKind.get(e.kind) ?? []), dayKey(e.at)]);
  }

  for (const ev of events) {
    const match = KEY_KIND.find((k) => k.test.test(ev.title));
    if (!match) continue;
    const dates = byKind.get(match.kind);
    if (!dates || dates.length === 0) continue;
    const d = dayKey(ev.at);
    if (dates.includes(d)) {
      ev.verification = "verified";
      ev.verificationNote = "Matches the official government release schedule.";
      continue;
    }
    // Only flag a conflict when the official schedule covers the same week —
    // otherwise the official feed simply has no entry to compare against.
    const near = dates.some((x) => Math.abs(Date.parse(x) - Date.parse(d)) <= 5 * 86_400_000);
    if (near) {
      ev.verification = "conflict";
      ev.verificationNote = `Calendar conflict — verification required (official schedule lists ${dates.join(", ")}).`;
    }
  }
  return true;
}

/* ───────────────────────────────── cache ───────────────────────────────── */

const TTL_MS = 60 * 60_000;
let cache: { at: number; value: ForexCalendarResult } | null = null;

export async function fetchForexCalendar(force = false): Promise<ForexCalendarResult> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value;

  const fetchedAt = new Date().toISOString();
  const from = new Date(Date.now() - 2 * 86_400_000);
  const to = new Date(Date.now() + 45 * 86_400_000);

  let events: ForexEvent[] = [];
  let provider: string | null = null;
  let error: string | undefined;

  try {
    events = await fetchTradingView(from, to);
    provider = "Forex Calendar (TradingView)";
  } catch (e) {
    error = e instanceof Error ? e.message : "primary calendar unavailable";
    try {
      events = await fetchForexFactory();
      provider = "Forex Calendar (Forex Factory)";
      error = undefined;
    } catch (e2) {
      error = `${error}; ${e2 instanceof Error ? e2.message : "fallback calendar unavailable"}`;
    }
  }

  let validated = false;
  if (events.length > 0) {
    try {
      validated = await crossCheck(events);
    } catch {
      validated = false;
    }
  }

  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const value: ForexCalendarResult = {
    available: events.length > 0,
    provider,
    events,
    fetchedAt,
    validationUnavailable: !validated,
    ...(error ? { error } : {}),
  };

  // Never cache a total failure — retry on the next request instead.
  if (value.available) cache = { at: Date.now(), value };
  return value;
}
