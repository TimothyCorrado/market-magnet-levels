// Coverage Trend & Recovery Engine v2 (v2.7.0)
// Pure helpers — consumed by AI Review and SystemHealth.
//
// Inputs:
//   audit: { days: Array<{ date, expected, actual, coveragePct, health, isHoliday? }> }
//
// Outputs explain WHY snapshots were missed (holiday / market closed /
// outside-window / cron failure / yahoo failure / unknown) and surface
// 5-day vs 20-day trend so the user/AI can see whether coverage is
// improving or regressing.

export type CoverageDay = {
  date: string;
  expected: number;
  actual: number;
  coveragePct: number;
  health: string;
  isHoliday?: boolean;
};

export type MissReason =
  | "holiday"
  | "weekend"
  | "outside-window"
  | "partial-cron-failure"
  | "total-cron-failure"
  | "yahoo-failure-suspected"
  | "ok";

export type CoverageDayDiagnosis = CoverageDay & {
  missed: number;
  missReason: MissReason;
  explanation: string;
};

export type CoverageTrend = {
  days: CoverageDayDiagnosis[];
  coverage5d: number;
  coverage20d: number;
  recoveryRate: number; // actual / expected over the window we have
  expectedSnapshots: number;
  actualSnapshots: number;
  recoveredSnapshots: number; // approximated as actual above floor (≥80% baseline)
  trend: "improving" | "stable" | "degrading";
  alarmLevel: "ok" | "warning" | "critical";
  topMissReasons: { reason: MissReason; days: number }[];
};

function diagnoseDay(d: CoverageDay): CoverageDayDiagnosis {
  const missed = Math.max(0, (d.expected || 0) - (d.actual || 0));
  let reason: MissReason;
  let explanation: string;

  if (d.isHoliday) {
    reason = "holiday";
    explanation = "US market holiday — no expected snapshots.";
  } else if (d.expected === 0) {
    reason = "weekend";
    explanation = "Weekend or off-session — no expected snapshots.";
  } else if (missed === 0) {
    reason = "ok";
    explanation = "All expected snapshots collected.";
  } else if (d.coveragePct >= 80) {
    reason = "partial-cron-failure";
    explanation = `Minor gap (${missed} of ${d.expected} missed) — likely a 5-min cron skip or a transient Yahoo timeout.`;
  } else if (d.coveragePct >= 30) {
    reason = "yahoo-failure-suspected";
    explanation = `Large gap (${missed} of ${d.expected} missed) — Yahoo options chain unavailable or rate-limited for an extended block.`;
  } else if (d.coveragePct > 0) {
    reason = "total-cron-failure";
    explanation = `Severe gap (${missed} of ${d.expected} missed) — backend cron likely down for most of the session.`;
  } else {
    reason = "total-cron-failure";
    explanation = "No snapshots captured during the session — cron job did not run or backend was offline.";
  }
  return { ...d, missed, missReason: reason, explanation };
}

function avg(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

export function computeCoverageTrend(input: { days?: CoverageDay[] } | null | undefined): CoverageTrend {
  const raw = input?.days ?? [];
  const diagnosed = raw.map(diagnoseDay);

  // Only trading days (expected > 0) count toward coverage averages.
  const trading = diagnosed.filter((d) => (d.expected ?? 0) > 0);
  const last5 = trading.slice(0, 5);
  const last20 = trading.slice(0, 20);

  const coverage5d = Math.round(avg(last5.map((d) => d.coveragePct)));
  const coverage20d = Math.round(avg(last20.map((d) => d.coveragePct)));

  const expectedSnapshots = trading.reduce((s, d) => s + (d.expected || 0), 0);
  const actualSnapshots = trading.reduce((s, d) => s + (d.actual || 0), 0);
  const recoveryRate = expectedSnapshots > 0
    ? Math.round((actualSnapshots / expectedSnapshots) * 100)
    : 0;

  // "Recovered" = actuals captured on days where the day was salvaged above
  // a 50% baseline (i.e. self-healing succeeded in restoring at least half
  // the session). Days below 50% are counted as un-recovered.
  const recoveredSnapshots = trading
    .filter((d) => d.coveragePct >= 50)
    .reduce((s, d) => s + d.actual, 0);

  // Trend: compare last-5 vs prior-15 average.
  const prior15 = trading.slice(5, 20);
  const prior15Avg = avg(prior15.map((d) => d.coveragePct));
  const last5Avg = avg(last5.map((d) => d.coveragePct));
  const delta = last5Avg - prior15Avg;
  const trend: CoverageTrend["trend"] =
    Math.abs(delta) < 3 ? "stable" : delta > 0 ? "improving" : "degrading";

  const alarmLevel: CoverageTrend["alarmLevel"] =
    coverage5d < 50 ? "critical" : coverage5d < 80 ? "warning" : "ok";

  // Top miss reasons (excluding "ok"/"holiday"/"weekend").
  const reasonCounts = new Map<MissReason, number>();
  for (const d of trading) {
    if (d.missReason === "ok") continue;
    reasonCounts.set(d.missReason, (reasonCounts.get(d.missReason) ?? 0) + 1);
  }
  const topMissReasons = [...reasonCounts.entries()]
    .map(([reason, days]) => ({ reason, days }))
    .sort((a, b) => b.days - a.days);

  return {
    days: diagnosed,
    coverage5d,
    coverage20d,
    recoveryRate,
    expectedSnapshots,
    actualSnapshots,
    recoveredSnapshots,
    trend,
    alarmLevel,
    topMissReasons,
  };
}
