// Official U.S. economic release schedule.
//
// Authoritative sources ONLY — no recurrence rules, no AI, no cached guesses:
//   BLS  https://www.bls.gov/schedule/           (ICS feed: CPI, PPI, Employment Situation, JOLTS)
//   BEA  https://www.bea.gov/news/schedule       (Personal Income & Outlays / PCE, GDP)
//   Fed  https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm (FOMC, press conference, minutes)
//
// A source that fails yields ZERO events for that source. We never fall back
// to an inferred schedule: a missing catalyst is preferable to a fabricated one.

import type {
  EconCalendarResult,
  EconEventKind,
  EconSourceStatus,
  VerifiedEconEvent,
} from "./econ-types";

const ET = "America/New_York";

const BLS_ICS = "https://www.bls.gov/schedule/news_release/bls.ics";
const BLS_PAGE = "https://www.bls.gov/schedule/";
const BEA_PAGE = "https://www.bea.gov/news/schedule";
const FED_PAGE = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";

const UA = "Mozilla/5.0 (compatible; MarketCatalystsBot/1.0; +https://lovable.dev)";

async function get(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,text/calendar,*/*" },
  });
  if (!res.ok) throw new Error(`${new URL(url).hostname} responded ${res.status}`);
  return res.text();
}

/* ─────────────────────────── timezone conversion ───────────────────────── */

function tzOffsetMinutes(tz: string, at: Date): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name ?? "");
  if (!m) return 0;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** Exact UTC instant for a wall-clock time in `tz` (DST-correct). */
function zonedInstant(tz: string, y: number, mo: number, d: number, h: number, mi: number): Date {
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  let ts = naive - tzOffsetMinutes(tz, new Date(naive)) * 60_000;
  ts = naive - tzOffsetMinutes(tz, new Date(ts)) * 60_000;
  return new Date(ts);
}

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

function clockLabel(h: number, mi: number): string {
  const suffix = h >= 12 ? "PM" : "AM";
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr}:${String(mi).padStart(2, "0")} ${suffix} ET`;
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

const strip = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function build(
  parts: {
    kind: EconEventKind;
    eventName: string;
    eventType: string;
    y: number;
    m: number;
    d: number;
    hour: number;
    minute: number;
    source: VerifiedEconEvent["source"];
    sourceUrl: string;
    note?: string;
  },
  verifiedAt: string,
): VerifiedEconEvent {
  const { kind, eventName, eventType, y, m, d, hour, minute, source, sourceUrl, note } = parts;
  return {
    id: `${kind}:${iso(y, m, d)}`,
    eventName,
    eventType,
    kind,
    officialDate: iso(y, m, d),
    officialTime: clockLabel(hour, minute),
    timezone: ET,
    at: zonedInstant(ET, y, m, d, hour, minute).toISOString(),
    source,
    sourceUrl,
    verified: true,
    lastVerifiedAt: verifiedAt,
    confidence: "high",
    ...(note ? { note } : {}),
  };
}

/* ──────────────────────────────── BLS (ICS) ────────────────────────────── */

const BLS_MAP: { test: RegExp; kind: EconEventKind; name: string; type: string }[] = [
  { test: /^employment situation$/i, kind: "nfp", name: "Employment Situation (Nonfarm Payrolls)", type: "Employment" },
  { test: /^consumer price index$/i, kind: "cpi", name: "CPI (Headline + Core)", type: "Inflation" },
  { test: /^producer price index$/i, kind: "ppi", name: "PPI", type: "Inflation" },
  { test: /^job openings and labor turnover survey$/i, kind: "jolts", name: "JOLTS Job Openings", type: "Employment" },
];

function parseBls(text: string, verifiedAt: string): VerifiedEconEvent[] {
  // unfold RFC-5545 continuation lines
  const lines = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const out: VerifiedEconEvent[] = [];
  let cur: Record<string, string> | null = null;

  for (const line of lines) {
    if (line.startsWith("BEGIN:VEVENT")) cur = {};
    else if (line.startsWith("END:VEVENT")) {
      if (cur) {
        const summary = (cur["SUMMARY"] ?? "").trim();
        const dt = cur["DTSTART"] ?? "";
        const map = BLS_MAP.find((m) => m.test.test(summary));
        const m = /(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(dt);
        if (map && m) {
          out.push(
            build(
              {
                kind: map.kind,
                eventName: map.name,
                eventType: map.type,
                y: Number(m[1]),
                m: Number(m[2]),
                d: Number(m[3]),
                hour: Number(m[4] ?? "8"),
                minute: Number(m[5] ?? "30"),
                source: "BLS",
                sourceUrl: BLS_PAGE,
              },
              verifiedAt,
            ),
          );
        }
      }
      cur = null;
    } else if (cur) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const key = line.slice(0, idx).split(";")[0].toUpperCase();
        cur[key] = line.slice(idx + 1);
      }
    }
  }
  return out;
}

/* ──────────────────────────────── BEA (HTML) ───────────────────────────── */

function parseBea(html: string, verifiedAt: string): VerifiedEconEvent[] {
  const out: VerifiedEconEvent[] = [];
  let year = new Date().getUTCFullYear();

  for (const row of html.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
    const cells = (row.match(/<t[dh][\s\S]*?<\/t[dh]>/g) ?? []).map(strip);
    if (cells.length === 0) continue;
    const yr = /Year\s+(\d{4})/i.exec(cells.join(" "));
    if (yr) {
      year = Number(yr[1]);
      continue;
    }
    const when = /^([A-Za-z]+)\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(cells[0] ?? "");
    if (!when) continue;
    const title = cells[cells.length - 1] ?? "";
    const mi = MONTHS.indexOf(when[1].toLowerCase());
    if (mi < 0) continue;
    let hour = Number(when[3]) % 12;
    if (/pm/i.test(when[5])) hour += 12;

    const kind: EconEventKind | null = /personal income and outlays/i.test(title)
      ? "core_pce"
      : /\bgdp\b|gross domestic product/i.test(title)
        ? "gdp"
        : null;
    if (!kind) continue;

    out.push(
      build(
        {
          kind,
          eventName: kind === "core_pce" ? "Personal Income & Outlays (Core PCE)" : "GDP",
          eventType: kind === "core_pce" ? "Inflation" : "Economy",
          y: year,
          m: mi + 1,
          d: Number(when[2]),
          hour,
          minute: Number(when[4]),
          source: "BEA",
          sourceUrl: BEA_PAGE,
          note: title,
        },
        verifiedAt,
      ),
    );
  }
  return out;
}

/* ────────────────────────── Federal Reserve (HTML) ─────────────────────── */

function parseFomc(html: string, verifiedAt: string): VerifiedEconEvent[] {
  const out: VerifiedEconEvent[] = [];
  // Split the page into per-year panels: <a id="...">2026 FOMC Meetings</a>
  const panels = html.split(/<a id="[^"]*">\s*(\d{4})\s+FOMC Meetings\s*<\/a>/);
  for (let i = 1; i < panels.length; i += 2) {
    const year = Number(panels[i]);
    const body = panels[i + 1] ?? "";
    for (const row of body.match(/<div class="[^"]*fomc-meeting"[\s\S]*?<\/div>\s*<\/div>/g) ?? []) {
      const month = /fomc-meeting__month[^>]*>\s*<strong>([A-Za-z]+)<\/strong>/.exec(row);
      const date = /fomc-meeting__date[^>]*>([^<]*)</.exec(row);
      if (!month || !date) continue;
      const mi = MONTHS.indexOf(month[1].toLowerCase());
      const dm = /(\d{1,2})(?:\s*-\s*(\d{1,2}))?(\*?)/.exec(date[1].trim());
      if (mi < 0 || !dm) continue;

      const startDay = Number(dm[1]);
      const endDay = dm[2] ? Number(dm[2]) : startDay;
      // Cross-month meetings (e.g. "April 29-1") end in the following month.
      let m = mi + 1;
      let y = year;
      if (endDay < startDay) {
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
      }
      const sep = dm[3] === "*";
      const hasPresser = /Press Conference/i.test(row);

      out.push(
        build(
          {
            kind: "fomc",
            eventName: "FOMC Decision",
            eventType: "Federal Reserve",
            y,
            m,
            d: endDay,
            hour: 14,
            minute: 0,
            source: "Federal Reserve",
            sourceUrl: FED_PAGE,
            note: sep ? "Meeting associated with a Summary of Economic Projections." : undefined,
          },
          verifiedAt,
        ),
      );

      // A Chair press conference is only emitted when the official calendar
      // confirms one for that meeting — it is never assumed.
      if (hasPresser) {
        out.push(
          build(
            {
              kind: "powell",
              eventName: "FOMC Chair Press Conference",
              eventType: "Federal Reserve",
              y,
              m,
              d: endDay,
              hour: 14,
              minute: 30,
              source: "Federal Reserve",
              sourceUrl: FED_PAGE,
            },
            verifiedAt,
          ),
        );
      }

      const minutes = /\(Released\s+([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\)/.exec(row);
      if (minutes) {
        const mmi = MONTHS.indexOf(minutes[1].toLowerCase());
        if (mmi >= 0) {
          out.push(
            build(
              {
                kind: "fed_minutes",
                eventName: "FOMC Minutes",
                eventType: "Federal Reserve",
                y: Number(minutes[3]),
                m: mmi + 1,
                d: Number(minutes[2]),
                hour: 14,
                minute: 0,
                source: "Federal Reserve",
                sourceUrl: FED_PAGE,
              },
              verifiedAt,
            ),
          );
        }
      }
    }
  }
  return out;
}

/* ───────────────────────────────── cache ───────────────────────────────── */

const TTL_MS = 6 * 3600_000;
let cache: { at: number; value: EconCalendarResult } | null = null;

export async function fetchEconomicCalendar(force = false): Promise<EconCalendarResult> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value;

  const verifiedAt = new Date().toISOString();
  const jobs: {
    source: EconSourceStatus["source"];
    run: () => Promise<VerifiedEconEvent[]>;
  }[] = [
    { source: "BLS", run: async () => parseBls(await get(BLS_ICS), verifiedAt) },
    { source: "BEA", run: async () => parseBea(await get(BEA_PAGE), verifiedAt) },
    { source: "Federal Reserve", run: async () => parseFomc(await get(FED_PAGE), verifiedAt) },
  ];

  const settled = await Promise.all(
    jobs.map(async (j) => {
      try {
        const events = await j.run();
        return { status: { source: j.source, ok: events.length > 0, count: events.length, error: events.length ? null : "No events parsed" }, events };
      } catch (e) {
        return {
          status: {
            source: j.source,
            ok: false,
            count: 0,
            error: e instanceof Error ? e.message : "Fetch failed",
          },
          events: [] as VerifiedEconEvent[],
        };
      }
    }),
  );

  // Keep a rolling window: from 7 days back (for "Completed Today") to +120d.
  const lo = Date.now() - 7 * 86_400_000;
  const hi = Date.now() + 120 * 86_400_000;
  const events = settled
    .flatMap((s) => s.events)
    .filter((e) => {
      const t = Date.parse(e.at);
      return t >= lo && t <= hi;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const sources = settled.map((s) => s.status);
  const value: EconCalendarResult = {
    available: events.length > 0,
    partial: sources.some((s) => !s.ok),
    events,
    sources,
    fetchedAt: verifiedAt,
  };

  // Never cache a total failure — retry on the next request instead.
  if (value.available) cache = { at: Date.now(), value };
  return value;
}
