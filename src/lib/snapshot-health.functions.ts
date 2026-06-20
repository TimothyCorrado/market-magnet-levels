import { createServerFn } from "@tanstack/react-start";

export type DayCoverage = {
  date: string; // YYYY-MM-DD (CT calendar)
  expected: number;
  actual: number;
  coveragePct: number;
  health: "healthy" | "delayed" | "missing" | "off-hours";
  isHoliday?: boolean;
};

export type SnapshotHealth = {
  ticker: string;
  lastSnapshotAt: string | null;
  lastSnapshotMinutesAgo: number | null;
  nextSnapshotAt: string | null;
  todayCount: number;
  expectedToday: number;
  todayCoveragePct: number;
  missingBlocks: string[]; // ISO bucket timestamps that are missing (today)
  consecutiveMissing: number;
  status: "healthy" | "delayed" | "missing" | "off-hours";
  isHoliday: boolean;
  last5Days: {
    totalExpected: number;
    totalActual: number;
    coveragePct: number;
    days: DayCoverage[];
  };
};

// ===== Time helpers (Central Time) =====

function getCtParts(d: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    weekday: g("weekday"),
    year: Number(g("year")),
    month: Number(g("month")),
    day: Number(g("day")),
    hour: Number(g("hour")),
    minute: Number(g("minute")),
  };
}

// Convert a CT calendar date (Y/M/D + H:M) to a UTC Date.
function ctToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  for (const utcHour of [hour + 5, hour + 6]) {
    const cand = new Date(Date.UTC(year, month - 1, day, utcHour, minute, 0));
    const c = getCtParts(cand);
    if (c.year === year && c.month === month && c.day === day && c.hour === hour && c.minute === minute) {
      return cand;
    }
  }
  return new Date(Date.UTC(year, month - 1, day, hour + 6, minute));
}

// ===== US market holidays (NYSE) =====
// Maintained list of full-day closures. Early-close days (1:00 PM ET) are
// represented separately so the expected-bucket count is correct.
const FULL_DAY_HOLIDAYS = new Set<string>([
  // 2025
  "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18",
  "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27",
  "2025-12-25",
  // 2026
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  // 2027
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);

// Early-close days (12:00 PM CT / 1:00 PM ET) — partial sessions
const EARLY_CLOSE = new Set<string>([
  "2025-07-03", "2025-11-28", "2025-12-24",
  "2026-11-27", "2026-12-24",
  "2027-11-26",
]);

function isWeekendCt(weekday: string): boolean {
  return weekday === "Sat" || weekday === "Sun";
}

function ymd(y: number, m: number, d: number): string {
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  return `${y}-${mm}-${dd}`;
}

// Return [sessionStartUtc, sessionEndUtc] in UTC for a given CT calendar date,
// or null if it is a non-trading day (weekend or full holiday).
function sessionWindowFor(y: number, m: number, d: number): [Date, Date] | null {
  const dateStr = ymd(y, m, d);
  if (FULL_DAY_HOLIDAYS.has(dateStr)) return null;
  // Need to check weekday — build a date and inspect
  const probe = ctToUtc(y, m, d, 12, 0);
  const wk = getCtParts(probe).weekday;
  if (isWeekendCt(wk)) return null;
  const start = ctToUtc(y, m, d, 8, 30);
  const endHour = EARLY_CLOSE.has(dateStr) ? 12 : 15;
  const end = ctToUtc(y, m, d, endHour, 0);
  return [start, end];
}

function expectedBucketsForRange(startUtcMs: number, endUtcMs: number): string[] {
  const out: string[] = [];
  for (let t = startUtcMs; t <= endUtcMs; t += 5 * 60_000) {
    out.push(new Date(t).toISOString());
  }
  return out;
}

function consecutiveMissingTail(expected: string[], have: Set<string>): number {
  let count = 0;
  for (let i = expected.length - 1; i >= 0; i--) {
    if (!have.has(expected[i])) count++;
    else break;
  }
  return count;
}

function classify(
  coveragePct: number,
  consecMissing: number,
  inSession: boolean,
): DayCoverage["health"] {
  if (!inSession) {
    if (coveragePct >= 95) return "healthy";
    if (consecMissing >= 4 || coveragePct < 50) return "missing";
    return "delayed";
  }
  if (consecMissing >= 4) return "missing";
  if (consecMissing >= 1) return "delayed";
  return "healthy";
}

// Subtract N calendar days from a CT date.
function addDaysCt(y: number, m: number, d: number, delta: number): { y: number; m: number; d: number } {
  // Use UTC arithmetic for stable day math, then re-derive CT parts at noon to avoid DST edges.
  const ms = Date.UTC(y, m - 1, d, 12) + delta * 86_400_000;
  const cur = new Date(ms);
  const p = getCtParts(cur);
  return { y: p.year, m: p.month, d: p.day };
}

export const fetchSnapshotHealth = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({
    ticker: d.ticker.toUpperCase().trim(),
  }))
  .handler(async ({ data }): Promise<SnapshotHealth> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const now = new Date();
    const ctNow = getCtParts(now);

    // --- Today coverage ---
    const todayWindow = sessionWindowFor(ctNow.year, ctNow.month, ctNow.day);
    const todayDateStr = ymd(ctNow.year, ctNow.month, ctNow.day);
    const isHoliday = FULL_DAY_HOLIDAYS.has(todayDateStr);

    let expectedToday: string[] = [];
    let sessionStart = 0;
    let sessionEnd = 0;
    let inSession = false;

    if (todayWindow) {
      sessionStart = todayWindow[0].getTime();
      sessionEnd = todayWindow[1].getTime();
      const upper = Math.min(now.getTime(), sessionEnd);
      if (now.getTime() >= sessionStart) {
        expectedToday = expectedBucketsForRange(sessionStart, upper);
        inSession = now.getTime() <= sessionEnd;
      }
    }

    // Fetch a window large enough to cover last 5 *trading* days (~10 calendar days)
    const tenDaysAgo = addDaysCt(ctNow.year, ctNow.month, ctNow.day, -14);
    const lookbackStart = ctToUtc(tenDaysAgo.y, tenDaysAgo.m, tenDaysAgo.d, 0, 0);

    const { data: rows, error } = await supabaseAdmin
      .from("snapshots" as never)
      .select("created_at, bucket_ts")
      .eq("ticker", data.ticker)
      .gte("created_at", lookbackStart.toISOString())
      .order("created_at", { ascending: false })
      .limit(5000);

    if (error) throw new Error(error.message);

    const allRows = (rows ?? []) as Array<{ created_at: string; bucket_ts: string | null }>;

    const lastSnap = allRows[0]?.created_at ?? null;
    const lastMinAgo = lastSnap
      ? Math.round((now.getTime() - new Date(lastSnap).getTime()) / 60_000)
      : null;

    // Today's buckets present
    const todayHave = new Set<string>();
    for (const r of allRows) {
      if (!r.bucket_ts) continue;
      const ms = new Date(r.bucket_ts).getTime();
      if (ms >= sessionStart && ms <= sessionEnd) {
        todayHave.add(new Date(r.bucket_ts).toISOString());
      }
    }
    const missing = expectedToday.filter((b) => !todayHave.has(b));
    const consec = consecutiveMissingTail(expectedToday, todayHave);
    const todayCoverage =
      expectedToday.length === 0 ? 0 : ((expectedToday.length - missing.length) / expectedToday.length) * 100;

    let status: SnapshotHealth["status"];
    if (isHoliday) {
      status = "off-hours";
    } else if (!todayWindow) {
      status = "off-hours"; // weekend
    } else if (now.getTime() < sessionStart) {
      status = "off-hours"; // pre-market
    } else if (expectedToday.length === 0) {
      status = "off-hours";
    } else {
      status = classify(todayCoverage, consec, inSession);
    }

    // Next snapshot estimate
    let nextSnapshotAt: string | null = null;
    if (todayWindow && now.getTime() < sessionEnd) {
      const baseMs = Math.max(now.getTime(), sessionStart);
      const next = Math.ceil(baseMs / (5 * 60_000)) * 5 * 60_000;
      if (next <= sessionEnd) nextSnapshotAt = new Date(next).toISOString();
    }

    // --- Last 5 trading days (excluding today) ---
    const last5: DayCoverage[] = [];
    let cursor = addDaysCt(ctNow.year, ctNow.month, ctNow.day, -1);
    let tries = 0;
    while (last5.length < 5 && tries < 14) {
      tries++;
      const win = sessionWindowFor(cursor.y, cursor.m, cursor.d);
      const dateStr = ymd(cursor.y, cursor.m, cursor.d);
      if (win) {
        const [s, e] = win;
        const expected = expectedBucketsForRange(s.getTime(), e.getTime());
        const have = new Set<string>();
        for (const r of allRows) {
          if (!r.bucket_ts) continue;
          const ms = new Date(r.bucket_ts).getTime();
          if (ms >= s.getTime() && ms <= e.getTime()) {
            have.add(new Date(r.bucket_ts).toISOString());
          }
        }
        const miss = expected.filter((b) => !have.has(b));
        const c = consecutiveMissingTail(expected, have);
        const cov = expected.length === 0 ? 0 : ((expected.length - miss.length) / expected.length) * 100;
        last5.push({
          date: dateStr,
          expected: expected.length,
          actual: expected.length - miss.length,
          coveragePct: cov,
          health: classify(cov, c, false),
        });
      }
      cursor = addDaysCt(cursor.y, cursor.m, cursor.d, -1);
    }

    const totalExpected5 = last5.reduce((a, b) => a + b.expected, 0);
    const totalActual5 = last5.reduce((a, b) => a + b.actual, 0);
    const cov5 = totalExpected5 === 0 ? 0 : (totalActual5 / totalExpected5) * 100;

    return {
      ticker: data.ticker,
      lastSnapshotAt: lastSnap,
      lastSnapshotMinutesAgo: lastMinAgo,
      nextSnapshotAt,
      todayCount: expectedToday.length - missing.length,
      expectedToday: expectedToday.length,
      todayCoveragePct: todayCoverage,
      missingBlocks: missing,
      consecutiveMissing: consec,
      status,
      isHoliday,
      last5Days: {
        totalExpected: totalExpected5,
        totalActual: totalActual5,
        coveragePct: cov5,
        days: last5,
      },
    };
  });

// ===== Audit: arbitrary N-day history =====

export type AuditDay = DayCoverage;

export const fetchSnapshotAudit = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string; days?: number }) => ({
    ticker: d.ticker.toUpperCase().trim(),
    days: Math.max(1, Math.min(60, d.days ?? 14)),
  }))
  .handler(async ({ data }): Promise<{ ticker: string; days: AuditDay[] }> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const now = new Date();
    const ctNow = getCtParts(now);

    const lookbackCt = addDaysCt(ctNow.year, ctNow.month, ctNow.day, -(data.days + 5));
    const lookbackStart = ctToUtc(lookbackCt.y, lookbackCt.m, lookbackCt.d, 0, 0);

    const { data: rows, error } = await supabaseAdmin
      .from("snapshots" as never)
      .select("bucket_ts")
      .eq("ticker", data.ticker)
      .gte("created_at", lookbackStart.toISOString())
      .order("created_at", { ascending: false })
      .limit(20_000);

    if (error) throw new Error(error.message);

    const all = (rows ?? []) as Array<{ bucket_ts: string | null }>;

    const out: AuditDay[] = [];
    let cursor = { y: ctNow.year, m: ctNow.month, d: ctNow.day };
    let scanned = 0;
    while (out.length < data.days && scanned < data.days + 14) {
      scanned++;
      const dateStr = ymd(cursor.y, cursor.m, cursor.d);
      const win = sessionWindowFor(cursor.y, cursor.m, cursor.d);
      const isHoliday = FULL_DAY_HOLIDAYS.has(dateStr);
      if (win) {
        const [s, e] = win;
        const isToday =
          cursor.y === ctNow.year && cursor.m === ctNow.month && cursor.d === ctNow.day;
        const upperMs = isToday ? Math.min(now.getTime(), e.getTime()) : e.getTime();
        const expected = upperMs >= s.getTime() ? expectedBucketsForRange(s.getTime(), upperMs) : [];
        const have = new Set<string>();
        for (const r of all) {
          if (!r.bucket_ts) continue;
          const ms = new Date(r.bucket_ts).getTime();
          if (ms >= s.getTime() && ms <= upperMs) {
            have.add(new Date(r.bucket_ts).toISOString());
          }
        }
        const miss = expected.filter((b) => !have.has(b));
        const c = consecutiveMissingTail(expected, have);
        const cov = expected.length === 0 ? 0 : ((expected.length - miss.length) / expected.length) * 100;
        out.push({
          date: dateStr,
          expected: expected.length,
          actual: expected.length - miss.length,
          coveragePct: cov,
          health: expected.length === 0 ? "off-hours" : classify(cov, c, isToday && now.getTime() <= e.getTime()),
          isHoliday: false,
        });
      } else if (isHoliday) {
        out.push({
          date: dateStr,
          expected: 0,
          actual: 0,
          coveragePct: 0,
          health: "off-hours",
          isHoliday: true,
        });
      }
      cursor = addDaysCt(cursor.y, cursor.m, cursor.d, -1);
    }

    return { ticker: data.ticker, days: out };
  });

// ===== Force snapshot (developer tool) =====

export const forceSnapshotNow = createServerFn({ method: "POST" })
  .inputValidator((d: { ticker: string }) => ({
    ticker: d.ticker.toUpperCase().trim(),
  }))
  .handler(async ({ data }) => {
    const { fetchOptions } = await import("@/lib/options.functions");
    const { saveSnapshot } = await import("@/lib/snapshots.functions");
    const opts = await fetchOptions({ data: { ticker: data.ticker } });
    const result = await saveSnapshot({
      data: {
        ticker: opts.ticker,
        expiration: opts.expiration,
        current_price: opts.price,
        call_wall: opts.callWall,
        put_wall: opts.putWall,
        oi_magnet: opts.oiMagnet,
        gamma_wall: opts.gammaWall,
        gamma_magnet: opts.gammaMagnet,
        expected_move: null,
        supports: (opts.topSupports ?? []).map((s) => s.strike),
        resistances: (opts.topResistances ?? []).map((s) => s.strike),
        vwap: null,
      },
    });
    return result;
  });
