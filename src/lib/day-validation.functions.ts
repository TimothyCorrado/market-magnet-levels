import { createServerFn } from "@tanstack/react-start";

/* ============================================================
 * Day Validation Engine (v3.9)
 * Persists premarket / intraday / close market-structure snapshots
 * for each (ticker, trade_date) and computes:
 *   - Migration analysis (gravity, center, cluster, magnet, gamma wall)
 *   - Prediction scorecard
 *   - Day-type classification
 *   - Accuracy metrics
 *   - Learned lessons
 * ========================================================= */

export type Zone = { low: number; high: number; strength?: number } | null;
export type StructureSnap = {
  time: string; // ISO
  price: number | null;
  gravityZone: Zone;
  gravityCenter: number | null;
  floor: Zone;
  ceiling: Zone;
  magnet: number | null;
  gammaWall: number | null;
  institutionalCluster: number | null;
  bias?: string | null;
  expectedMove?: number | null;
  state?: string | null;
};

export type DayValidationRow = {
  id: string;
  ticker: string;
  trade_date: string;
  premarket: StructureSnap | null;
  intraday_latest: StructureSnap | null;
  close: StructureSnap | null;
  open_price: number | null;
  high_price: number | null;
  low_price: number | null;
  close_price: number | null;
  day_type: string | null;
  scorecard: Record<string, "success" | "partial" | "fail"> | null;
  migration: Record<string, any> | null;
  accuracy: Record<string, boolean | null> | null;
  lessons: string[] | null;
  finalized: boolean;
  created_at: string;
  updated_at: string;
};

/* ---------- Helpers ---------- */
function isoDate(d = new Date()): string {
  // Trading day in America/Chicago (where the user is). YYYY-MM-DD.
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(d);
}
function ctHour(d = new Date()): number {
  const h = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "2-digit",
    hour12: false,
  }).format(d);
  return parseInt(h, 10);
}

/** Premarket = before 08:30 CT (regular open). After ≥ 15:00 CT = close window. */
export function classifyWindow(d = new Date()): "premarket" | "intraday" | "close" {
  const h = ctHour(d);
  if (h < 8) return "premarket";
  if (h >= 15) return "close";
  return "intraday";
}

/* ============================================================
 * Record / capture
 * ========================================================= */
export const recordStructureSnap = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      ticker: string;
      tradeDate?: string;
      window: "premarket" | "intraday" | "close";
      snapshot: StructureSnap;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ticker = data.ticker.toUpperCase();
    const tradeDate = data.tradeDate ?? isoDate();
    const snap = data.snapshot;

    // Fetch existing row to merge
    const { data: existing } = await supabaseAdmin
      .from("day_validations" as any)
      .select("*")
      .eq("ticker", ticker)
      .eq("trade_date", tradeDate)
      .maybeSingle();

    const row: any = existing ?? {
      ticker,
      trade_date: tradeDate,
      premarket: null,
      intraday_latest: null,
      close: null,
      open_price: null,
      high_price: null,
      low_price: null,
      close_price: null,
      finalized: false,
    };

    // Only set premarket once (preserve the very first one captured).
    if (data.window === "premarket" && !row.premarket) {
      row.premarket = snap;
      if (snap.price != null && row.open_price == null) row.open_price = snap.price;
    }
    // Always update intraday_latest.
    row.intraday_latest = snap;

    // Close: write or overwrite (allow refinement during the close window).
    if (data.window === "close") {
      row.close = snap;
      if (snap.price != null) row.close_price = snap.price;
    }

    // High / low track during the day.
    if (snap.price != null) {
      row.high_price = row.high_price == null ? snap.price : Math.max(row.high_price, snap.price);
      row.low_price = row.low_price == null ? snap.price : Math.min(row.low_price, snap.price);
      // backfill open from first observation if we missed premarket
      if (row.open_price == null) row.open_price = snap.price;
    }
    row.updated_at = new Date().toISOString();

    const { error } = await supabaseAdmin
      .from("day_validations" as any)
      .upsert(row, { onConflict: "ticker,trade_date" });
    if (error) throw new Error(error.message);
    return { ok: true, window: data.window };
  });

/* ============================================================
 * Read
 * ========================================================= */
export const fetchDayValidation = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string; tradeDate?: string }) => d)
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ticker = data.ticker.toUpperCase();
    const tradeDate = data.tradeDate ?? isoDate();
    const { data: row, error } = await supabaseAdmin
      .from("day_validations" as any)
      .select("*")
      .eq("ticker", ticker)
      .eq("trade_date", tradeDate)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return ((row as unknown) as DayValidationRow | null) ?? null;
  });

export const fetchDayValidationHistory = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string; limit?: number }) => d)
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ticker = data.ticker.toUpperCase();
    const limit = Math.min(Math.max(data.limit ?? 30, 1), 200);
    const { data: rows, error } = await supabaseAdmin
      .from("day_validations" as any)
      .select("*")
      .eq("ticker", ticker)
      .order("trade_date", { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return (((rows as unknown) as DayValidationRow[] | null)) ?? [];
  });

/* ============================================================
 * Finalize (migration + scorecard + classification + lessons)
 * ========================================================= */

function zonesEqual(a: Zone, b: Zone): boolean {
  if (!a || !b) return false;
  return a.low === b.low && a.high === b.high;
}
function zoneStr(z: Zone): string {
  if (!z) return "—";
  return z.low === z.high ? String(z.low) : `${z.low}–${z.high}`;
}
function shiftPoints(a: Zone, b: Zone): number | null {
  if (!a || !b) return null;
  const midA = (a.low + a.high) / 2;
  const midB = (b.low + b.high) / 2;
  return +(midB - midA).toFixed(2);
}
function classifyMigration(maxShift: number): "Stable" | "Minor Shift" | "Moderate Shift" | "Major Shift" {
  const m = Math.abs(maxShift);
  if (m < 0.5) return "Stable";
  if (m < 2) return "Minor Shift";
  if (m < 5) return "Moderate Shift";
  return "Major Shift";
}

function computeMigration(pre: StructureSnap | null, close: StructureSnap | null) {
  if (!pre || !close) return null;
  const gravity = {
    from: zoneStr(pre.gravityZone),
    to: zoneStr(close.gravityZone),
    deltaPoints: shiftPoints(pre.gravityZone, close.gravityZone),
    stable: zonesEqual(pre.gravityZone, close.gravityZone),
  };
  const gravityCenter = {
    from: pre.gravityCenter,
    to: close.gravityCenter,
    delta:
      pre.gravityCenter != null && close.gravityCenter != null
        ? +(close.gravityCenter - pre.gravityCenter).toFixed(2)
        : null,
  };
  const cluster = {
    from: pre.institutionalCluster,
    to: close.institutionalCluster,
    delta:
      pre.institutionalCluster != null && close.institutionalCluster != null
        ? +(close.institutionalCluster - pre.institutionalCluster).toFixed(2)
        : null,
  };
  const magnet = {
    from: pre.magnet,
    to: close.magnet,
    delta:
      pre.magnet != null && close.magnet != null ? +(close.magnet - pre.magnet).toFixed(2) : null,
  };
  const gammaWall = {
    from: pre.gammaWall,
    to: close.gammaWall,
    delta:
      pre.gammaWall != null && close.gammaWall != null
        ? +(close.gammaWall - pre.gammaWall).toFixed(2)
        : null,
  };
  const shifts = [
    gravityCenter.delta,
    cluster.delta,
    magnet.delta,
    gammaWall.delta,
  ].filter((v): v is number => v != null);
  const maxShift = shifts.length ? Math.max(...shifts.map((s) => Math.abs(s))) : 0;
  return {
    gravity,
    gravityCenter,
    cluster,
    magnet,
    gammaWall,
    classification: classifyMigration(maxShift),
    maxShift,
  };
}

function pctIn(value: number | null, z: Zone): boolean {
  if (value == null || !z) return false;
  return value >= z.low && value <= z.high;
}

function computeScorecard(
  pre: StructureSnap | null,
  close: StructureSnap | null,
  ohlc: { open: number | null; high: number | null; low: number | null; close: number | null },
) {
  if (!pre || !close) return null;
  const cp = ohlc.close ?? close.price ?? null;

  // Gravity prediction: did price end inside premarket gravity zone (or near it)?
  let gravity: "success" | "partial" | "fail" = "fail";
  if (pre.gravityZone && cp != null) {
    if (pctIn(cp, pre.gravityZone)) gravity = "success";
    else {
      const dist = Math.min(
        Math.abs(cp - pre.gravityZone.low),
        Math.abs(cp - pre.gravityZone.high),
      );
      gravity = dist <= 2 ? "partial" : "fail";
    }
  }

  // Expected range: high/low within premarket [floor, ceiling]
  let expectedRange: "success" | "partial" | "fail" = "fail";
  if (pre.floor && pre.ceiling && ohlc.high != null && ohlc.low != null) {
    const within = ohlc.high <= pre.ceiling.high && ohlc.low >= pre.floor.low;
    if (within) expectedRange = "success";
    else {
      const breachHigh = Math.max(0, ohlc.high - pre.ceiling.high);
      const breachLow = Math.max(0, pre.floor.low - ohlc.low);
      expectedRange = breachHigh + breachLow <= 3 ? "partial" : "fail";
    }
  }

  // Bias: did direction match? bias from premarket vs sign(close - open)
  let bias: "success" | "partial" | "fail" = "fail";
  if (pre.bias && ohlc.open != null && cp != null) {
    const move = cp - ohlc.open;
    const expectedUp = /bull/i.test(pre.bias);
    const expectedDown = /bear/i.test(pre.bias);
    if (expectedUp && move > 0) bias = "success";
    else if (expectedDown && move < 0) bias = "success";
    else if (Math.abs(move) < 1) bias = "partial";
    else bias = "fail";
  }

  // Institutional cluster: close within 1 point?
  let cluster: "success" | "partial" | "fail" = "fail";
  if (pre.institutionalCluster != null && cp != null) {
    const d = Math.abs(cp - pre.institutionalCluster);
    cluster = d <= 1 ? "success" : d <= 3 ? "partial" : "fail";
  }

  // Magnet: did price touch within 1 point intraday?
  let magnet: "success" | "partial" | "fail" = "fail";
  if (pre.magnet != null && ohlc.high != null && ohlc.low != null) {
    const touched = pre.magnet <= ohlc.high && pre.magnet >= ohlc.low;
    if (touched) magnet = "success";
    else {
      const dist = Math.min(Math.abs(ohlc.high - pre.magnet), Math.abs(pre.magnet - ohlc.low));
      magnet = dist <= 2 ? "partial" : "fail";
    }
  }

  // Gamma wall respect: price didn't decisively break wall (within 0.5 of wall held as S/R)
  let gammaWall: "success" | "partial" | "fail" = "fail";
  if (pre.gammaWall != null && ohlc.high != null && ohlc.low != null && cp != null) {
    const w = pre.gammaWall;
    const breakDist = Math.max(0, ohlc.high - w, w - ohlc.low);
    if (breakDist <= 0.5) gammaWall = "success";
    else if (breakDist <= 2) gammaWall = "partial";
    else gammaWall = "fail";
  }

  return { gravity, expectedRange, bias, cluster, magnet, gammaWall };
}

function classifyDayType(
  ohlc: { open: number | null; high: number | null; low: number | null; close: number | null },
  pre: StructureSnap | null,
): string {
  const { open, high, low, close } = ohlc;
  if (open == null || close == null || high == null || low == null) return "Unknown";
  const range = high - low;
  const body = close - open;
  const bodyAbs = Math.abs(body);
  const closeNearHigh = high - close <= range * 0.2;
  const closeNearLow = close - low <= range * 0.2;
  const closeNearOpen = bodyAbs <= range * 0.2;

  // Gap from premarket open vs prior close — approximate using premarket price vs open
  const gap = pre?.price != null ? Math.abs(open - pre.price) : 0;

  if (closeNearOpen && range < 5) return "Gamma Pinning";
  if (body > 0 && closeNearHigh && range > 5) return gap > 3 ? "Gap & Go" : "Trend Up";
  if (body < 0 && closeNearLow && range > 5) return gap > 3 ? "Gap & Go" : "Trend Down";
  if (gap > 3 && Math.abs(body) < range * 0.4) return "Gap Fill";
  if (range > 10 && Math.abs(body) < range * 0.3) return "Range Expansion";
  if (Math.sign(body) !== Math.sign(pre?.price != null ? open - pre.price : body)) return "Reversion";
  if (range > 8 && bodyAbs > range * 0.6) return "Breakout";
  return "Failed Breakout";
}

function generateLessons(
  scorecard: ReturnType<typeof computeScorecard>,
  migration: ReturnType<typeof computeMigration>,
  dayType: string,
  pre: StructureSnap | null,
  ohlc: { open: number | null; high: number | null; low: number | null; close: number | null },
): string[] {
  const lessons: string[] = [];
  if (!scorecard) return lessons;
  if (scorecard.gammaWall === "success" && scorecard.magnet !== "success") {
    lessons.push("Gamma Wall was more influential than Magnet today.");
  }
  if (scorecard.cluster === "success") {
    lessons.push("Institutional cluster accurately predicted closing area.");
  }
  if (scorecard.gravity === "fail" && dayType.startsWith("Trend")) {
    lessons.push("Reduce pinning confidence when gravity breaks during a trend day.");
  }
  if (migration && migration.classification !== "Stable" && migration.gravityCenter.delta != null) {
    const dir = migration.gravityCenter.delta > 0 ? "higher" : "lower";
    lessons.push(`Gravity migrated ${dir} with price (${migration.gravityCenter.delta}).`);
  }
  if (pre?.ceiling && ohlc.high != null && ohlc.high <= pre.ceiling.high + 0.5 && scorecard.bias === "fail") {
    lessons.push(`Resistance cluster at ${pre.ceiling.high} rejected price.`);
  }
  if (scorecard.expectedRange === "fail") {
    lessons.push("Expected range was too narrow — widen ranges in elevated-IV regimes.");
  }
  if (lessons.length === 0) lessons.push("No notable deviations — model performed as expected.");
  return lessons;
}

export const finalizeDayValidation = createServerFn({ method: "POST" })
  .inputValidator((d: { ticker: string; tradeDate?: string; force?: boolean }) => d)
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ticker = data.ticker.toUpperCase();
    const tradeDate = data.tradeDate ?? isoDate();
    const { data: row, error } = await supabaseAdmin
      .from("day_validations" as any)
      .select("*")
      .eq("ticker", ticker)
      .eq("trade_date", tradeDate)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return { ok: false, reason: "no_row" };
    const r = (row as unknown) as DayValidationRow;
    if (r.finalized && !data.force) return { ok: true, finalized: true, cached: true };

    // Use close snapshot if present, else intraday_latest
    const pre = (r.premarket as StructureSnap | null) ?? null;
    const close = (r.close as StructureSnap | null) ?? (r.intraday_latest as StructureSnap | null);
    const ohlc = {
      open: r.open_price,
      high: r.high_price,
      low: r.low_price,
      close: r.close_price ?? close?.price ?? null,
    };
    const migration = computeMigration(pre, close);
    const scorecard = computeScorecard(pre, close, ohlc);
    const dayType = classifyDayType(ohlc, pre);
    const lessons = generateLessons(scorecard, migration, dayType, pre, ohlc);

    const accuracy = scorecard
      ? {
          gravityHold: scorecard.gravity === "success",
          gravityFailure: scorecard.gravity === "fail",
          magnetTouch: scorecard.magnet === "success",
          magnetReach: scorecard.magnet !== "fail",
          gammaWallRespect: scorecard.gammaWall === "success",
          floorHold: pre?.floor && ohlc.low != null ? ohlc.low >= pre.floor.low - 0.5 : null,
          ceilingHold:
            pre?.ceiling && ohlc.high != null ? ohlc.high <= pre.ceiling.high + 0.5 : null,
          rangeAccuracy: scorecard.expectedRange === "success",
          biasAccuracy: scorecard.bias === "success",
        }
      : null;

    const { error: upErr } = await supabaseAdmin
      .from("day_validations" as any)
      .update({
        migration,
        scorecard,
        day_type: dayType,
        lessons,
        accuracy,
        finalized: true,
        updated_at: new Date().toISOString(),
      })
      .eq("ticker", ticker)
      .eq("trade_date", tradeDate);
    if (upErr) throw new Error(upErr.message);

    return { ok: true, finalized: true, migration, scorecard, dayType, lessons, accuracy };
  });

/* ============================================================
 * Accuracy aggregates (last N / all time)
 * ========================================================= */
export const fetchAccuracyMetrics = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => d)
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ticker = data.ticker.toUpperCase();
    const { data: rows, error } = await supabaseAdmin
      .from("day_validations" as any)
      .select("trade_date, accuracy, finalized")
      .eq("ticker", ticker)
      .eq("finalized", true)
      .order("trade_date", { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    const list = ((rows as any[]) ?? []).filter((r) => r.accuracy);

    const slice = (n: number) => list.slice(0, n);
    const pct = (xs: any[], k: string) => {
      const vals = xs.map((r) => r.accuracy?.[k]).filter((v) => typeof v === "boolean");
      if (!vals.length) return null;
      return Math.round((vals.filter(Boolean).length / vals.length) * 100);
    };
    const aggregate = (xs: any[]) => ({
      sampleSize: xs.length,
      gravityHold: pct(xs, "gravityHold"),
      gravityFailure: pct(xs, "gravityFailure"),
      magnetTouch: pct(xs, "magnetTouch"),
      magnetReach: pct(xs, "magnetReach"),
      gammaWallRespect: pct(xs, "gammaWallRespect"),
      floorHold: pct(xs, "floorHold"),
      ceilingHold: pct(xs, "ceilingHold"),
      rangeAccuracy: pct(xs, "rangeAccuracy"),
      biasAccuracy: pct(xs, "biasAccuracy"),
    });
    return {
      last5: aggregate(slice(5)),
      last20: aggregate(slice(20)),
      allTime: aggregate(list),
    };
  });
