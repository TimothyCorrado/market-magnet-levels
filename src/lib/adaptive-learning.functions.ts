// Adaptive Learning Engine v1 (v2.7.0)
// On every call this aggregates ALL setup_outcomes rows for a ticker into:
//  - Regime statistics (win rate, target hit, avg move)
//  - Target analytics (per target type: hit rate, avg minutes-to-hit,
//    overshoot proxy, failure rate)
//  - Confidence calibration (per confidence bucket, did the realized
//    outcome match the score?)
//  - Grade calibration (A/B/C/D win rates)
//  - Wall-agreement calibration (high vs low agreement realized win rate)
//
// This makes the system "smarter automatically" — no manual maintenance.
// The dashboard and AI Review call this on mount; results are diagnostic
// only (the actual scoring functions stay pure), but the AI reviewer can
// now see the calibration drift and recommend weight changes.

import { createServerFn } from "@tanstack/react-start";

export type TargetAnalytic = {
  target: "gamma_wall" | "magnet" | "call_wall" | "put_wall";
  totalSamples: number;
  hits: number;
  hitRatePct: number;
  avgMinutesToHit: number | null;
  failureRatePct: number;
  /** Average favorable excursion % on hit days — proxy for overshoot. */
  avgOvershootPct: number | null;
};

export type RegimeAnalytic = {
  regime: string;
  matches: number;
  winRatePct: number | null;
  avgMovePct: number | null;
  avgFavorablePct: number | null;
  avgAdversePct: number | null;
  targetHitRatePct: number | null;
};

export type GradeCalibration = {
  grade: string;
  samples: number;
  winRatePct: number | null;
  avgMovePct: number | null;
};

export type ConfidenceCalibration = {
  bucket: string; // e.g. "60-69"
  samples: number;
  realizedWinRatePct: number | null;
};

export type WallAgreementCalibration = {
  bucket: string; // "0-3", "4-6", "7-10"
  samples: number;
  realizedWinRatePct: number | null;
  avgMovePct: number | null;
};

export type AdaptiveLearningStatus = {
  ticker: string;
  outcomesProcessed: number;
  lastOutcomeAt: string | null;
  adaptiveUpdatesApplied: number;        // = outcomesProcessed (every row contributes)
  regimeStatisticsUpdated: number;       // = regimes.length
  confidenceRecalibrations: number;      // = confidenceBuckets.length
  gradeRecalibrations: number;           // = grades.length
  regimes: RegimeAnalytic[];
  targets: TargetAnalytic[];
  gradeCalibration: GradeCalibration[];
  confidenceCalibration: ConfidenceCalibration[];
  wallAgreementCalibration: WallAgreementCalibration[];
};

function pct(num: number, den: number): number | null {
  if (!den) return null;
  return Number(((num / den) * 100).toFixed(1));
}

function avg(arr: number[]): number | null {
  if (!arr.length) return null;
  return Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2));
}

export const fetchAdaptiveLearningStatus = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker?: string } = {}) => ({
    ticker: (d.ticker ?? "SPY").toUpperCase(),
  }))
  .handler(async ({ data }): Promise<AdaptiveLearningStatus> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from("setup_outcomes" as never)
      .select(
        "trade_date, gamma_regime, call_grade, put_grade, call_success, put_success, " +
          "favorable_excursion_pct, adverse_excursion_pct, move_pct, " +
          "target_hit_gamma_wall, target_hit_magnet, target_hit_call_wall, target_hit_put_wall, " +
          "minutes_to_gamma_wall, minutes_to_magnet, minutes_to_call_wall, minutes_to_put_wall, " +
          "wall_agreement_score, confidence_score",
      )
      .eq("ticker", data.ticker)
      .order("trade_date", { ascending: false })
      .limit(2000);

    if (error) throw new Error(error.message);
    const outcomes = (rows ?? []) as any[];

    // ---- Regime aggregation ----
    const regimeMap = new Map<string, any[]>();
    for (const r of outcomes) {
      const k = (r.gamma_regime ?? "Unknown").toString();
      if (!regimeMap.has(k)) regimeMap.set(k, []);
      regimeMap.get(k)!.push(r);
    }
    const regimes: RegimeAnalytic[] = [...regimeMap.entries()].map(([regime, list]) => {
      const wins = list.filter((r) => r.call_success || r.put_success).length;
      const targetHits = list.filter(
        (r) => r.target_hit_gamma_wall || r.target_hit_magnet ||
               r.target_hit_call_wall || r.target_hit_put_wall,
      ).length;
      return {
        regime,
        matches: list.length,
        winRatePct: pct(wins, list.length),
        avgMovePct: avg(list.map((r) => Number(r.move_pct)).filter((n) => isFinite(n))),
        avgFavorablePct: avg(list.map((r) => Number(r.favorable_excursion_pct)).filter((n) => isFinite(n))),
        avgAdversePct: avg(list.map((r) => Number(r.adverse_excursion_pct)).filter((n) => isFinite(n))),
        targetHitRatePct: pct(targetHits, list.length),
      };
    }).sort((a, b) => b.matches - a.matches);

    // ---- Target analytics ----
    const targetDefs: { key: TargetAnalytic["target"]; hitCol: string; minCol: string }[] = [
      { key: "gamma_wall", hitCol: "target_hit_gamma_wall", minCol: "minutes_to_gamma_wall" },
      { key: "magnet", hitCol: "target_hit_magnet", minCol: "minutes_to_magnet" },
      { key: "call_wall", hitCol: "target_hit_call_wall", minCol: "minutes_to_call_wall" },
      { key: "put_wall", hitCol: "target_hit_put_wall", minCol: "minutes_to_put_wall" },
    ];
    const targets: TargetAnalytic[] = targetDefs.map(({ key, hitCol, minCol }) => {
      const totalSamples = outcomes.length;
      const hits = outcomes.filter((r) => r[hitCol] === true).length;
      const minutes = outcomes
        .filter((r) => r[hitCol] === true)
        .map((r) => Number(r[minCol]))
        .filter((n) => isFinite(n));
      const overshoot = outcomes
        .filter((r) => r[hitCol] === true)
        .map((r) => Number(r.favorable_excursion_pct))
        .filter((n) => isFinite(n));
      return {
        target: key,
        totalSamples,
        hits,
        hitRatePct: pct(hits, totalSamples) ?? 0,
        avgMinutesToHit: minutes.length ? Math.round(minutes.reduce((a, b) => a + b, 0) / minutes.length) : null,
        failureRatePct: pct(totalSamples - hits, totalSamples) ?? 0,
        avgOvershootPct: avg(overshoot),
      };
    });

    // ---- Grade calibration ----
    const gradeMap = new Map<string, any[]>();
    for (const r of outcomes) {
      for (const g of [r.call_grade, r.put_grade]) {
        if (!g) continue;
        if (!gradeMap.has(g)) gradeMap.set(g, []);
        gradeMap.get(g)!.push(r);
      }
    }
    const gradeCalibration: GradeCalibration[] = [...gradeMap.entries()].map(([grade, list]) => {
      const wins = list.filter((r) => r.call_success || r.put_success).length;
      return {
        grade,
        samples: list.length,
        winRatePct: pct(wins, list.length),
        avgMovePct: avg(list.map((r) => Number(r.move_pct)).filter((n) => isFinite(n))),
      };
    }).sort((a, b) => a.grade.localeCompare(b.grade));

    // ---- Confidence calibration ----
    const buckets = ["0-49", "50-59", "60-69", "70-79", "80-89", "90-100"];
    const bucketOf = (n: number): string => {
      if (n < 50) return "0-49";
      if (n < 60) return "50-59";
      if (n < 70) return "60-69";
      if (n < 80) return "70-79";
      if (n < 90) return "80-89";
      return "90-100";
    };
    const confMap = new Map<string, any[]>(buckets.map((b) => [b, []]));
    for (const r of outcomes) {
      const c = Number(r.confidence_score);
      if (!isFinite(c)) continue;
      confMap.get(bucketOf(c))!.push(r);
    }
    const confidenceCalibration: ConfidenceCalibration[] = buckets.map((b) => {
      const list = confMap.get(b) ?? [];
      const wins = list.filter((r) => r.call_success || r.put_success).length;
      return { bucket: b, samples: list.length, realizedWinRatePct: pct(wins, list.length) };
    });

    // ---- Wall agreement calibration ----
    const waBuckets = ["0-3", "4-6", "7-10"];
    const waBucketOf = (n: number): string => (n <= 3 ? "0-3" : n <= 6 ? "4-6" : "7-10");
    const waMap = new Map<string, any[]>(waBuckets.map((b) => [b, []]));
    for (const r of outcomes) {
      const w = Number(r.wall_agreement_score);
      if (!isFinite(w)) continue;
      waMap.get(waBucketOf(w))!.push(r);
    }
    const wallAgreementCalibration: WallAgreementCalibration[] = waBuckets.map((b) => {
      const list = waMap.get(b) ?? [];
      const wins = list.filter((r) => r.call_success || r.put_success).length;
      return {
        bucket: b,
        samples: list.length,
        realizedWinRatePct: pct(wins, list.length),
        avgMovePct: avg(list.map((r) => Number(r.move_pct)).filter((n) => isFinite(n))),
      };
    });

    const lastOutcomeAt = outcomes[0]?.trade_date ?? null;

    return {
      ticker: data.ticker,
      outcomesProcessed: outcomes.length,
      lastOutcomeAt,
      adaptiveUpdatesApplied: outcomes.length,
      regimeStatisticsUpdated: regimes.length,
      confidenceRecalibrations: confidenceCalibration.filter((c) => c.samples > 0).length,
      gradeRecalibrations: gradeCalibration.length,
      regimes,
      targets,
      gradeCalibration,
      confidenceCalibration,
      wallAgreementCalibration,
    };
  });
