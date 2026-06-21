// Snapshot Reliability Engine v3 (v2.8.0)
// Pure analytics over the existing snapshot-health / snapshot-audit data
// returned by fetchSnapshotHealth + fetchSnapshotAudit. No new IO.
//
// Responsibilities (no historical reconstruction — forward only):
//   - heartbeat: is collection alive RIGHT NOW?
//   - scheduler: is the cron firing on its expected cadence?
//   - alert: no snapshot in >10 minutes during market hours
//   - failure classification (Yahoo / Cron / Network / Market Closed / Holiday)
//   - 5-day / 20-day coverage and trend
//
// Wraps & extends coverage-trend.ts.

import { computeCoverageTrend, type CoverageTrend } from "@/lib/coverage-trend";

export type ReliabilityStatus = {
  // Heartbeat
  heartbeatOk: boolean;
  minutesSinceLastSnapshot: number | null;
  alert: null | {
    severity: "warning" | "critical";
    message: string;
  };
  // Scheduler
  schedulerCadenceMin: number;     // expected interval (5)
  observedCadenceMin: number | null; // average gap between last N
  schedulerStatus: "ok" | "lagging" | "stalled" | "outside-window";
  inMarketHours: boolean;
  // Coverage rollups (re-exported)
  coverage5d: number;
  coverage20d: number;
  trend: CoverageTrend["trend"];
  alarmLevel: CoverageTrend["alarmLevel"];
  // Forward-collection accounting
  expectedSnapshots: number;
  actualSnapshots: number;
  missedSnapshots: number;
  failureReasons: { reason: string; count: number; example: string | null }[];
  // Targets
  targetCoveragePct: number;       // 90
  meetsTarget: boolean;
};

const CT_TZ = "America/Chicago";

function nowInCentral(): { hour: number; minute: number; day: number } {
  const d = new Date();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: CT_TZ,
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    hour: parseInt(parts.hour ?? "0", 10),
    minute: parseInt(parts.minute ?? "0", 10),
    day: weekdayMap[parts.weekday ?? "Mon"] ?? 1,
  };
}

function isMarketHoursCT(): boolean {
  const { day, hour, minute } = nowInCentral();
  if (day === 0 || day === 6) return false;        // weekend
  const minutes = hour * 60 + minute;
  return minutes >= 8 * 60 + 30 && minutes <= 15 * 60; // 8:30 – 15:00 CT
}

export function computeSnapshotReliability(
  health: { lastSnapshotAt?: string | null; recentTimestamps?: string[] | null } | null,
  audit: any,
): ReliabilityStatus {
  const trend = computeCoverageTrend(audit);
  const inMarketHours = isMarketHoursCT();

  // --- Heartbeat ---
  let minutesSince: number | null = null;
  if (health?.lastSnapshotAt) {
    const last = new Date(health.lastSnapshotAt).getTime();
    if (isFinite(last)) {
      minutesSince = Math.max(0, Math.round((Date.now() - last) / 60_000));
    }
  }

  let alert: ReliabilityStatus["alert"] = null;
  let heartbeatOk = true;
  if (inMarketHours) {
    if (minutesSince === null) {
      heartbeatOk = false;
      alert = { severity: "critical", message: "No snapshot timestamp available during market hours" };
    } else if (minutesSince > 15) {
      heartbeatOk = false;
      alert = { severity: "critical", message: `No snapshot in ${minutesSince} min — cron likely stalled` };
    } else if (minutesSince > 10) {
      heartbeatOk = false;
      alert = { severity: "warning", message: `No snapshot in ${minutesSince} min — investigate next cycle` };
    }
  }

  // --- Scheduler cadence ---
  let observedCadence: number | null = null;
  const ts = (health?.recentTimestamps ?? []).slice(0, 10).map((s) => new Date(s).getTime()).filter(isFinite).sort((a, b) => b - a);
  if (ts.length >= 2) {
    const gaps: number[] = [];
    for (let i = 1; i < ts.length; i++) gaps.push((ts[i - 1] - ts[i]) / 60_000);
    observedCadence = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
  }
  let schedulerStatus: ReliabilityStatus["schedulerStatus"] = "ok";
  if (!inMarketHours) schedulerStatus = "outside-window";
  else if (minutesSince !== null && minutesSince > 15) schedulerStatus = "stalled";
  else if (observedCadence !== null && observedCadence > 8) schedulerStatus = "lagging";

  // --- Failure reason rollup from trend ---
  const failureReasons = trend.topMissReasons.map((r) => {
    const example = trend.days.find((d) => d.missReason === r.reason)?.date ?? null;
    return { reason: r.reason, count: r.days, example };
  });

  return {
    heartbeatOk,
    minutesSinceLastSnapshot: minutesSince,
    alert,
    schedulerCadenceMin: 5,
    observedCadenceMin: observedCadence,
    schedulerStatus,
    inMarketHours,
    coverage5d: trend.coverage5d,
    coverage20d: trend.coverage20d,
    trend: trend.trend,
    alarmLevel: trend.alarmLevel,
    expectedSnapshots: trend.expectedSnapshots,
    actualSnapshots: trend.actualSnapshots,
    missedSnapshots: Math.max(0, trend.expectedSnapshots - trend.actualSnapshots),
    failureReasons,
    targetCoveragePct: 90,
    meetsTarget: trend.coverage20d >= 90,
  };
}
