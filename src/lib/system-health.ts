/**
 * System Health Engine — quantifies how trustworthy & self-consistent the
 * Market Walls platform is right now. Pure functions only: every input is
 * already fetched elsewhere (snapshot health, db stats, change log,
 * project memory, live TCC). Used by the dashboard SystemHealthCard and
 * by the AI Review Package "System Health" section.
 *
 * All scores are 0–100. `Overall` is the average of the five pillars.
 */

export type HealthTier = "Excellent" | "Healthy" | "Warning" | "Critical";

export type HealthPillar = {
  key: string;
  label: string;
  score: number;     // 0-100
  tier: HealthTier;
  detail: string;
};

export type SystemHealth = {
  overall: number;
  tier: HealthTier;
  pillars: HealthPillar[];
  // Self-maintenance status — what would have required a manual button before.
  autoStatus: {
    changeLogMissing: number;
    roadmapStale: number;
    snapshotCoveragePct: number;
    snapshotRecoveryRatePct: number;
    outcomesProgress: { current: number; target: number; pct: number };
    estimatedDaysUntilUsefulSample: number;
  };
  // Project Maturity is a separate roll-up used to decide where to invest
  // next: features vs. data collection vs. validation vs. calibration.
  maturity: {
    overall: number;
    architecture: number;
    dataCollection: number;
    historicalValidation: number;
    confidenceCalibration: number;
  };
};

function tierFor(score: number): HealthTier {
  if (score >= 90) return "Excellent";
  if (score >= 75) return "Healthy";
  if (score >= 50) return "Warning";
  return "Critical";
}

export type SystemHealthInputs = {
  spyHealth: any | null;       // fetchSnapshotHealth("SPY")
  dbStats: { totalSnapshots: number; totalOutcomes: number; totalTradingDays: number } | null;
  audit: { days?: Array<{ expected: number; actual: number; coveragePct: number }> } | null;
  changeLog: Array<{ feature: string; created_at?: string }> | null;
  knownFeatures: Array<{ feature: string }>;
  roadmap: {
    implemented: string[];
    in_progress: string[];
    planned: string[];
  } | null;
  tcc: any | null;             // window.__marketWallsTCC
  outcomesTarget?: number;     // default 200 (per requirements)
  expectedFeatureBacklog?: number; // for maturity — how many features = "done"
  /** v2.6.0 inputs */
  visibleFeatures?: number;    // features visible in the AI Review (for coverage pillar)
  futureTimestamps?: number;   // count of change-log entries dated in the future
};

export function computeSystemHealth(inp: SystemHealthInputs): SystemHealth {
  const outcomesTarget = inp.outcomesTarget ?? 200;
  const featureBacklog = inp.expectedFeatureBacklog ?? 45;

  // ----- 1. Snapshot Coverage Pillar -----
  const todayCov = Number(inp.spyHealth?.todayCoveragePct ?? 0);
  const fiveDayCov = Number(inp.spyHealth?.last5Days?.coveragePct ?? todayCov);
  const snapshotScore = Math.max(0, Math.min(100, Math.round((todayCov * 0.4 + fiveDayCov * 0.6))));
  const snapshotPillar: HealthPillar = {
    key: "snapshots",
    label: "Snapshot Coverage",
    score: snapshotScore,
    tier: tierFor(snapshotScore),
    detail: `today ${todayCov.toFixed(1)}% · 5-day ${fiveDayCov.toFixed(1)}%`,
  };

  // ----- 2. Historical Outcomes Pillar -----
  const outcomes = inp.dbStats?.totalOutcomes ?? 0;
  const outcomesPct = Math.min(100, Math.round((outcomes / outcomesTarget) * 100));
  const historicalPillar: HealthPillar = {
    key: "outcomes",
    label: "Historical Outcomes",
    score: outcomesPct,
    tier: tierFor(outcomesPct),
    detail: `${outcomes} / ${outcomesTarget} outcomes (${outcomesPct}%)`,
  };

  // ----- 3. Futures Freshness Pillar -----
  const fc = inp.tcc?.futuresConfirmation;
  let futuresScore = 0;
  let futuresDetail = "unavailable";
  if (fc?.available) {
    const age = Number(fc.ageSeconds ?? 9999);
    if (age <= 60) futuresScore = 100;
    else if (age <= 300) futuresScore = 85;
    else if (age <= 900) futuresScore = 65;
    else if (age <= 3600) futuresScore = 40;
    else futuresScore = 20;
    futuresDetail = `${fc.reliability ?? "?"} · ${Math.round(age / 60)} min old`;
  }
  const futuresPillar: HealthPillar = {
    key: "futures",
    label: "Futures Freshness",
    score: futuresScore,
    tier: tierFor(futuresScore),
    detail: futuresDetail,
  };

  // ----- 4. Change Log Sync Pillar -----
  const logSet = new Set((inp.changeLog ?? []).map((e) => e.feature.trim().toLowerCase()));
  const missing = inp.knownFeatures.filter((f) => !logSet.has(f.feature.trim().toLowerCase()));
  const known = inp.knownFeatures.length || 1;
  const logScore = Math.round(((known - missing.length) / known) * 100);
  const logPillar: HealthPillar = {
    key: "changeLog",
    label: "Change Log Sync",
    score: logScore,
    tier: tierFor(logScore),
    detail:
      missing.length === 0
        ? `✓ all ${known} features logged`
        : `${missing.length} missing of ${known}`,
  };

  // ----- 5. Roadmap Sync Pillar -----
  const knownLower = new Set(inp.knownFeatures.map((f) => f.feature.trim().toLowerCase()));
  const containsKnown = (item: string) => {
    const lo = item.trim().toLowerCase();
    for (const k of knownLower) {
      if (lo === k || lo.includes(k) || k.includes(lo)) return true;
    }
    return false;
  };
  const stalePlanned = (inp.roadmap?.planned ?? []).filter(containsKnown);
  const staleInProgress = (inp.roadmap?.in_progress ?? []).filter(containsKnown);
  const stale = stalePlanned.length + staleInProgress.length;
  const totalRoadmap =
    (inp.roadmap?.planned?.length ?? 0) +
    (inp.roadmap?.in_progress?.length ?? 0) +
    (inp.roadmap?.implemented?.length ?? 0);
  const roadmapScore = stale === 0
    ? 100
    : Math.max(0, Math.round(100 - (stale / Math.max(1, totalRoadmap)) * 100));
  const roadmapPillar: HealthPillar = {
    key: "roadmap",
    label: "Roadmap Sync",
    score: roadmapScore,
    tier: tierFor(roadmapScore),
    detail: stale === 0 ? "✓ no stale entries" : `${stale} stale entr${stale === 1 ? "y" : "ies"}`,
  };

  const pillars = [snapshotPillar, historicalPillar, futuresPillar, logPillar, roadmapPillar];
  const overall = Math.round(pillars.reduce((s, p) => s + p.score, 0) / pillars.length);

  // ----- Snapshot recovery rate (from audit) -----
  const auditDays = inp.audit?.days ?? [];
  const expectedSum = auditDays.reduce((s, d) => s + (d.expected || 0), 0);
  const actualSum = auditDays.reduce((s, d) => s + (d.actual || 0), 0);
  const recoveryRatePct = expectedSum > 0
    ? Math.round((actualSum / expectedSum) * 100)
    : Math.round(fiveDayCov);

  // ----- Days until useful sample (assume ~6 outcomes/day eventual) -----
  const perDay = inp.dbStats?.totalTradingDays
    ? Math.max(0.5, outcomes / inp.dbStats.totalTradingDays)
    : 1;
  const remaining = Math.max(0, outcomesTarget - outcomes);
  const daysUntilUseful = Math.ceil(remaining / Math.max(0.5, perDay));

  // ----- Project Maturity Score -----
  const architecture = Math.min(100, Math.round((inp.knownFeatures.length / featureBacklog) * 100));
  const dataCollection = snapshotScore;
  const historicalValidation = outcomesPct;
  const confidenceCalibration = inp.tcc?.attribution?.trustScore != null
    ? Math.round(inp.tcc.attribution.trustScore)
    : Math.round((futuresScore + historicalValidation + snapshotScore) / 3);
  const maturityOverall = Math.round(
    (architecture + dataCollection + historicalValidation + confidenceCalibration) / 4,
  );

  return {
    overall,
    tier: tierFor(overall),
    pillars,
    autoStatus: {
      changeLogMissing: missing.length,
      roadmapStale: stale,
      snapshotCoveragePct: Math.round(todayCov),
      snapshotRecoveryRatePct: recoveryRatePct,
      outcomesProgress: { current: outcomes, target: outcomesTarget, pct: outcomesPct },
      estimatedDaysUntilUsefulSample: daysUntilUseful,
    },
    maturity: {
      overall: maturityOverall,
      architecture,
      dataCollection,
      historicalValidation,
      confidenceCalibration,
    },
  };
}

export function confidenceLabelFor(outcomes: number): string {
  if (outcomes >= 200) return "Stable";
  if (outcomes >= 100) return "Medium";
  if (outcomes >= 50) return "Low";
  if (outcomes >= 20) return "Very Low";
  return "Insufficient";
}
