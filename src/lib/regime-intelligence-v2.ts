// Regime Intelligence v2 (v2.8.0)
// Wraps regime-confidence with an explanation of WHY this regime was
// selected for the current setup. Pure function.

import type { RegimeConfidence } from "@/lib/regime-confidence";

export type RegimeExplanation = {
  selectedRegime: string;
  confidence: number;
  tier: RegimeConfidence["tier"];
  sampleSize: number;
  winRate: number | null;
  targetHitRate: number | null;
  reasons: string[];
};

export type RegimeContext = {
  gammaRegime?: string | null;       // from gamma engine
  trendBias?: string | null;          // BULLISH / BEARISH / NEUTRAL
  wallAgreement?: number | null;     // 0..10
  spxAlignment?: number | null;      // -10..+10
  recentMovePct?: number | null;
};

export function explainRegime(
  ctx: RegimeContext,
  regimeStats: RegimeConfidence | null,
): RegimeExplanation {
  const reasons: string[] = [];
  const selected = (ctx.gammaRegime ?? "Mixed").toString();
  const lower = selected.toLowerCase();

  if (lower.includes("pinning")) reasons.push("Gamma engine reports flows concentrated at a single magnet → Gamma Pinning");
  if (lower.includes("trend")) reasons.push("Sequential snapshots show one-directional flow migration → Trend regime");
  if (lower.includes("range")) reasons.push("Walls bracketing spot are roughly symmetric → Range regime");
  if (lower.includes("mixed")) reasons.push("No single regime dominates the signal stack → Mixed");

  if ((ctx.wallAgreement ?? 0) >= 7) reasons.push(`High wall agreement (${ctx.wallAgreement?.toFixed(1)}/10) reinforces regime label`);
  if ((ctx.wallAgreement ?? 0) > 0 && (ctx.wallAgreement ?? 0) < 4) reasons.push("Low wall agreement softens regime confidence");

  if (ctx.spxAlignment !== null && Math.abs(ctx.spxAlignment ?? 0) >= 5) {
    reasons.push(`SPX alignment (${ctx.spxAlignment}) corroborates the directional component of the regime`);
  }

  if (ctx.trendBias && ctx.trendBias !== "NEUTRAL") {
    reasons.push(`Directional bias from confluence stack: ${ctx.trendBias}`);
  }

  if (!regimeStats || regimeStats.sampleSize < 5) {
    reasons.push("Insufficient historical samples for this regime — treat with caution");
  } else if (regimeStats.tier === "High") {
    reasons.push(`Historical stats are robust (n=${regimeStats.sampleSize}) — high regime confidence`);
  } else if (regimeStats.tier === "Medium") {
    reasons.push(`Historical stats moderately reliable (n=${regimeStats.sampleSize})`);
  }

  return {
    selectedRegime: selected,
    confidence: regimeStats?.confidence ?? 0,
    tier: regimeStats?.tier ?? "Insufficient",
    sampleSize: regimeStats?.sampleSize ?? 0,
    winRate: regimeStats?.winRate ?? null,
    targetHitRate: regimeStats?.targetHitRate ?? null,
    reasons,
  };
}
