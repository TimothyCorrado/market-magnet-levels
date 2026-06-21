// Regime Confidence Engine v1 (v2.7.0)
// Converts raw per-regime sample stats into a calibrated 0..100
// confidence number that says: "given the sample size and consistency
// of historical outcomes for this regime, how confident are we that the
// regime label is meaningful for the next trade?"
//
// Pure function. Reads HistoricalEngineStatus.regimeStats output.

export type RegimeStat = {
  regime: string;
  matches: number;
  winRate?: number | null;        // 0..100
  avgMovePct?: number | null;
  targetHitRate?: number | null;  // 0..100
};

export type RegimeConfidence = {
  regime: string;
  confidence: number;       // 0..100
  winRate: number | null;
  sampleSize: number;
  targetHitRate: number | null;
  tier: "High" | "Medium" | "Low" | "Insufficient";
  notes: string;
};

export function computeRegimeConfidence(stat: RegimeStat): RegimeConfidence {
  const n = stat.matches;
  // Sample-size component (asymptotic at n=100)
  const sampleScore = Math.min(60, Math.round(60 * (n / 100)));
  // Win-rate edge component — distance from 50/50 expressed in confidence pts.
  const win = stat.winRate ?? 50;
  const edge = Math.min(25, Math.round(Math.abs(win - 50)));
  // Target hit-rate component
  const hit = stat.targetHitRate ?? 50;
  const hitScore = Math.min(15, Math.round((hit / 100) * 15));

  const confidence = Math.max(0, Math.min(100, sampleScore + edge + hitScore));

  let tier: RegimeConfidence["tier"];
  if (n < 5) tier = "Insufficient";
  else if (confidence >= 75) tier = "High";
  else if (confidence >= 55) tier = "Medium";
  else tier = "Low";

  const notes = `n=${n} · win ${stat.winRate ?? "—"}% · hit ${stat.targetHitRate ?? "—"}% · sample ${sampleScore}/60 · edge ${edge}/25 · hit ${hitScore}/15`;

  return {
    regime: stat.regime,
    confidence,
    winRate: stat.winRate ?? null,
    sampleSize: n,
    targetHitRate: stat.targetHitRate ?? null,
    tier,
    notes,
  };
}

export function computeAllRegimeConfidence(stats: RegimeStat[] | null | undefined): RegimeConfidence[] {
  if (!stats?.length) return [];
  return stats.map(computeRegimeConfidence).sort((a, b) => b.confidence - a.confidence);
}
