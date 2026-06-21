/**
 * Wall Agreement Engine v1
 *
 * Identifies institutional clustering by finding where multiple important
 * market levels stack near each other (SPY walls, SPY gamma/magnet,
 * SPX walls/gamma converted to SPY-equivalent, ES futures level).
 *
 * Designed to be extended later with VIX, QQQ, NVDA, breadth, etc. New
 * contributors just need to be appended to the `contributors` input array
 * with a stable label and a numeric level (already normalised to SPY scale).
 */

export type WallContributor = {
  /** Stable display name — used in UI + AI Review. */
  label: string;
  /** Numeric level in the SAME price scale (SPY-equivalent). */
  level: number | null;
  /**
   * Weight of this contributor toward cluster strength. Wall types should be
   * heavier than confirmation signals (futures, breadth).
   */
  weight: number;
  /** Optional category tag for filtering/grouping. */
  kind: "wall" | "gamma" | "magnet" | "confirmation";
};

export type WallCluster = {
  /** Representative strike of the cluster (weighted average of members). */
  strike: number;
  /** Contributor labels that fall inside the cluster band. */
  contributors: { label: string; level: number; kind: WallContributor["kind"] }[];
  /** 0-10 cluster strength (sum of weights × tightness, capped). */
  strength: number;
  /** % distance from current price (positive = above, negative = below). */
  distancePct: number;
  /** Resolved role: support if below price, resistance if above, magnet if straddling. */
  role: "support" | "resistance" | "magnet";
};

export type WallAgreementResult = {
  /** 0-10 overall agreement score (how much institutional positioning agrees). */
  agreementScore: number;
  /** Human label for the agreement score band. */
  agreementLabel: "Weak" | "Moderate" | "Strong" | "Extreme";
  /** All clusters ranked by strength (top 5 returned). */
  clusters: WallCluster[];
  /** Best support cluster below current price. */
  primarySupport: WallCluster | null;
  /** Best resistance cluster above current price. */
  primaryResistance: WallCluster | null;
  /** Number of distinct contributors used. */
  contributorCount: number;
  /** Currently active contributor labels (those with a non-null level). */
  activeContributors: string[];
  /**
   * Per-contributor reasons that fed into the score, useful for AI explanation.
   */
  reasons: string[];
  /** Confidence/quality adjustments to surface in the TCC. */
  confidenceImpact: number; // -5..+15
  tradeQualityImpact: number; // -5..+10
};

function bandTolerancePct(price: number): number {
  // ~0.35% band — generous enough to catch SPX↔SPY rounding (SPX wall converted
  // to SPY-equivalent will rarely land exactly on a SPY strike).
  return 0.0035 * price;
}

function labelForScore(s: number): WallAgreementResult["agreementLabel"] {
  if (s >= 9) return "Extreme";
  if (s >= 6) return "Strong";
  if (s >= 3) return "Moderate";
  return "Weak";
}

export function computeWallAgreement(
  price: number,
  contributors: WallContributor[],
): WallAgreementResult {
  const active = contributors.filter(
    (c): c is WallContributor & { level: number } =>
      typeof c.level === "number" && isFinite(c.level),
  );
  if (!active.length || !price) {
    return {
      agreementScore: 0,
      agreementLabel: "Weak",
      clusters: [],
      primarySupport: null,
      primaryResistance: null,
      contributorCount: 0,
      activeContributors: [],
      reasons: ["No contributors available for agreement scoring."],
      confidenceImpact: 0,
      tradeQualityImpact: 0,
    };
  }

  const tol = bandTolerancePct(price);
  // Greedy clustering: sort by level, group anything within tolerance.
  const sorted = [...active].sort((a, b) => a.level - b.level);
  const rawClusters: (WallContributor & { level: number })[][] = [];
  let bucket: (WallContributor & { level: number })[] = [];
  for (const c of sorted) {
    if (!bucket.length) {
      bucket.push(c);
      continue;
    }
    const lastLevel = bucket[bucket.length - 1].level;
    if (Math.abs(c.level - lastLevel) <= tol) {
      bucket.push(c);
    } else {
      rawClusters.push(bucket);
      bucket = [c];
    }
  }
  if (bucket.length) rawClusters.push(bucket);

  const clusters: WallCluster[] = rawClusters.map((members) => {
    const totalW = members.reduce((s, m) => s + m.weight, 0);
    const strike = members.reduce((s, m) => s + m.level * m.weight, 0) / Math.max(totalW, 0.001);
    // Strength: sum of weights, scaled. A single wall ≈ 2.0; 4 aligned
    // contributors ≈ 9+. Cap at 10.
    const rawStrength = members.reduce((s, m) => s + m.weight, 0);
    const strength = Math.min(10, Math.round(rawStrength * 10) / 10);
    const distancePct = ((strike - price) / price) * 100;
    const role: WallCluster["role"] =
      Math.abs(distancePct) < 0.15 ? "magnet" : distancePct < 0 ? "support" : "resistance";
    return {
      strike: Math.round(strike * 100) / 100,
      contributors: members.map((m) => ({ label: m.label, level: m.level, kind: m.kind })),
      strength,
      distancePct: Math.round(distancePct * 100) / 100,
      role,
    };
  });

  clusters.sort((a, b) => b.strength - a.strength);
  const top = clusters.slice(0, 5);

  const primarySupport =
    clusters.filter((c) => c.role !== "resistance").sort((a, b) => b.strength - a.strength)[0] ??
    null;
  const primaryResistance =
    clusters.filter((c) => c.role !== "support").sort((a, b) => b.strength - a.strength)[0] ??
    null;

  // Overall agreement = strength of the densest cluster (the institutional
  // signal); secondary clusters bump it up slightly.
  const best = clusters[0]?.strength ?? 0;
  const second = clusters[1]?.strength ?? 0;
  const agreementScore = Math.min(10, Math.round((best + second * 0.2) * 10) / 10);
  const agreementLabel = labelForScore(agreementScore);

  const reasons: string[] = [];
  if (clusters[0]) {
    reasons.push(
      `Strongest cluster at ${clusters[0].strike} with ${clusters[0].contributors.length} contributors (${clusters[0].contributors
        .map((c) => c.label)
        .join(", ")}).`,
    );
  }
  if (primarySupport) {
    reasons.push(`Primary support cluster ${primarySupport.strike} (${primarySupport.strength}/10).`);
  }
  if (primaryResistance) {
    reasons.push(
      `Primary resistance cluster ${primaryResistance.strike} (${primaryResistance.strength}/10).`,
    );
  }

  // Confidence/quality impacts — only meaningful when agreement is real.
  let confidenceImpact = 0;
  let tradeQualityImpact = 0;
  if (agreementScore >= 9) {
    confidenceImpact = 15;
    tradeQualityImpact = 10;
  } else if (agreementScore >= 6) {
    confidenceImpact = 8;
    tradeQualityImpact = 5;
  } else if (agreementScore >= 3) {
    confidenceImpact = 3;
    tradeQualityImpact = 1;
  } else {
    // Conflicting / scattered signals slightly reduce confidence.
    confidenceImpact = -3;
    tradeQualityImpact = -1;
  }

  return {
    agreementScore,
    agreementLabel,
    clusters: top,
    primarySupport,
    primaryResistance,
    contributorCount: active.length,
    activeContributors: active.map((a) => a.label),
    reasons,
    confidenceImpact,
    tradeQualityImpact,
  };
}

/**
 * Convenience: assembles the standard Market Walls contributor list. Pass
 * already-converted SPY-equivalent levels.
 */
export function buildStandardContributors(args: {
  spyPutWall: number | null;
  spyCallWall: number | null;
  spyGammaWall: number | null;
  spyMagnet: number | null;
  spxPutWallEq: number | null;
  spxCallWallEq: number | null;
  spxGammaWallEq: number | null;
  spxMagnetEq: number | null;
  esLevelEq: number | null;
}): WallContributor[] {
  return [
    { label: "SPY Put Wall", level: args.spyPutWall, weight: 1.8, kind: "wall" },
    { label: "SPY Call Wall", level: args.spyCallWall, weight: 1.8, kind: "wall" },
    { label: "SPY Gamma Wall", level: args.spyGammaWall, weight: 1.6, kind: "gamma" },
    { label: "SPY Magnet", level: args.spyMagnet, weight: 1.4, kind: "magnet" },
    { label: "SPX Put Wall", level: args.spxPutWallEq, weight: 1.7, kind: "wall" },
    { label: "SPX Call Wall", level: args.spxCallWallEq, weight: 1.7, kind: "wall" },
    { label: "SPX Gamma Wall", level: args.spxGammaWallEq, weight: 1.5, kind: "gamma" },
    { label: "SPX Magnet", level: args.spxMagnetEq, weight: 1.2, kind: "magnet" },
    { label: "ES Futures Level", level: args.esLevelEq, weight: 1.0, kind: "confirmation" },
  ];
}
