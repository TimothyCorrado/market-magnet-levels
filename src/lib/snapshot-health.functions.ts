import { createServerFn } from "@tanstack/react-start";

export type SnapshotHealth = {
  ticker: string;
  lastSnapshotAt: string | null;
  lastSnapshotMinutesAgo: number | null;
  todayCount: number;
  expectedToday: number;
  missingBlocks: string[]; // ISO bucket timestamps that are missing
  status: "healthy" | "delayed" | "missing" | "off-hours";
};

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

// Compute the start (8:30 AM CT) of "today" in CT as a UTC Date.
function ctTodayStartUtc(now: Date): Date {
  const p = getCtParts(now);
  // Build a UTC time for 8:30 CT — find the UTC offset by reverse-derivation.
  // Construct a Date for 13:30 UTC and 14:30 UTC for that calendar day,
  // then pick the one whose CT representation matches 08:30.
  for (const utcHour of [13, 14]) {
    const candidate = new Date(
      Date.UTC(p.year, p.month - 1, p.day, utcHour, 30, 0),
    );
    const c = getCtParts(candidate);
    if (c.hour === 8 && c.minute === 30 && c.day === p.day) return candidate;
  }
  return new Date(Date.UTC(p.year, p.month - 1, p.day, 13, 30));
}

export const fetchSnapshotHealth = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({
    ticker: d.ticker.toUpperCase().trim(),
  }))
  .handler(async ({ data }): Promise<SnapshotHealth> => {
    const { supabaseAdmin } = await import(
      "@/integrations/supabase/client.server"
    );
    const now = new Date();
    const ctNow = getCtParts(now);
    const isWeekend = ctNow.weekday === "Sat" || ctNow.weekday === "Sun";

    const sessionStartUtc = ctTodayStartUtc(now);
    const sessionEndUtcMs =
      sessionStartUtc.getTime() + (6 * 60 + 30) * 60_000; // 8:30 → 15:00 CT
    const sessionEndUtc = new Date(sessionEndUtcMs);

    // Query snapshots from session start to now
    const { data: rows, error } = await supabaseAdmin
      .from("snapshots" as never)
      .select("created_at, bucket_ts")
      .eq("ticker", data.ticker)
      .gte("created_at", sessionStartUtc.toISOString())
      .order("created_at", { ascending: false })
      .limit(1000);

    if (error) throw new Error(error.message);

    const list = (rows ?? []) as Array<{
      created_at: string;
      bucket_ts: string | null;
    }>;

    const lastSnap = list[0]?.created_at ?? null;
    const lastMinutesAgo = lastSnap
      ? Math.round((now.getTime() - new Date(lastSnap).getTime()) / 60_000)
      : null;

    // Build expected 5-min buckets between 8:30 CT and min(now, 15:00 CT)
    const upperMs = Math.min(now.getTime(), sessionEndUtc.getTime());
    const expectedBuckets: string[] = [];
    for (
      let t = sessionStartUtc.getTime();
      t <= upperMs;
      t += 5 * 60_000
    ) {
      expectedBuckets.push(new Date(t).toISOString());
    }

    const haveBuckets = new Set(
      list
        .map((r) => r.bucket_ts)
        .filter((v): v is string => !!v)
        .map((v) => new Date(v).toISOString()),
    );

    const missing = expectedBuckets.filter((b) => !haveBuckets.has(b));

    // Status
    let status: SnapshotHealth["status"] = "healthy";
    if (isWeekend || now.getTime() < sessionStartUtc.getTime()) {
      status = "off-hours";
    } else if (list.length === 0 && expectedBuckets.length > 0) {
      status = "missing";
    } else if (
      lastMinutesAgo != null &&
      lastMinutesAgo > 12 &&
      now.getTime() <= sessionEndUtcMs
    ) {
      status = "delayed";
    } else if (missing.length >= 3 && now.getTime() <= sessionEndUtcMs) {
      status = "delayed";
    }

    return {
      ticker: data.ticker,
      lastSnapshotAt: lastSnap,
      lastSnapshotMinutesAgo: lastMinutesAgo,
      todayCount: list.length,
      expectedToday: expectedBuckets.length,
      missingBlocks: missing.slice(-20), // last 20 most-recent missing buckets
      status,
    };
  });
