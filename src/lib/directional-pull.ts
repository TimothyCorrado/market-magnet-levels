/**
 * Directional Pull Engine v4
 *
 * Distinct from Market Bias. Uses ONLY price location relative to:
 *  - Active Magnet
 *  - Gamma Wall
 *  - Expected Range Midpoint
 *
 * Hit-rate weighted. When Magnet and Gamma share a strike, pull strength
 * is amplified (institutional confluence).
 */

export type PullDirection = "Bullish" | "Bearish" | "Neutral";

export interface DirectionalPull {
  direction: PullDirection;
  /** Strike price the pull is directed toward (magnet/gamma cluster), if any. */
  target: number | null;
  /** 0–10 pull intensity. */
  strength: number;
  /** Net signed score (negative = bearish, positive = bullish). */
  score: number;
  reasons: string[];
  inputs: {
    price: number;
    magnet: number | null;
    gammaWall: number | null;
    rangeMid: number | null;
    sameStrike: boolean;
    magnetHitRate: number;
    gammaHitRate: number;
  };
}

const DEFAULT_MAGNET_HIT = 0.929;
const DEFAULT_GAMMA_HIT = 0.929;
// Range midpoint is a softer signal than institutional positioning.
const RANGE_MID_WEIGHT = 0.4;

/**
 * Compute a distance-decayed contribution.
 * Closer levels exert stronger pull. 0% away → full weight; 1% away → ~half.
 */
function decay(distPct: number): number {
  return 1 / (1 + Math.abs(distPct) * 100);
}

export function computeDirectionalPull(args: {
  price: number;
  magnet: number | null;
  gammaWall: number | null;
  rangeMid: number | null;
  magnetHitRate?: number;
  gammaHitRate?: number;
}): DirectionalPull {
  const {
    price,
    magnet,
    gammaWall,
    rangeMid,
    magnetHitRate = DEFAULT_MAGNET_HIT,
    gammaHitRate = DEFAULT_GAMMA_HIT,
  } = args;

  const reasons: string[] = [];
  let bull = 0;
  let bear = 0;
  let target: number | null = null;
  let targetWeight = 0;

  const sameStrike =
    magnet != null && gammaWall != null && Math.abs(magnet - gammaWall) < 0.01;
  const confluenceMult = sameStrike ? 1.5 : 1;

  if (magnet != null && price > 0) {
    const distPct = (magnet - price) / price;
    const w = magnetHitRate * decay(distPct) * confluenceMult;
    if (magnet > price) {
      bull += w;
      reasons.push(
        `Price ${(Math.abs(distPct) * 100).toFixed(2)}% below Magnet ${magnet}`,
      );
    } else if (magnet < price) {
      bear += w;
      reasons.push(
        `Price ${(Math.abs(distPct) * 100).toFixed(2)}% above Magnet ${magnet}`,
      );
    }
    if (w > targetWeight) {
      target = magnet;
      targetWeight = w;
    }
  }

  if (gammaWall != null && price > 0) {
    const distPct = (gammaWall - price) / price;
    const w = gammaHitRate * decay(distPct) * confluenceMult;
    if (gammaWall > price) {
      bull += w;
      reasons.push(
        `Price ${(Math.abs(distPct) * 100).toFixed(2)}% below Gamma Wall ${gammaWall}`,
      );
    } else if (gammaWall < price) {
      bear += w;
      reasons.push(
        `Price ${(Math.abs(distPct) * 100).toFixed(2)}% above Gamma Wall ${gammaWall}`,
      );
    }
    if (w > targetWeight) {
      target = gammaWall;
      targetWeight = w;
    }
  }

  if (rangeMid != null && price > 0) {
    const distPct = (rangeMid - price) / price;
    const w = RANGE_MID_WEIGHT * decay(distPct);
    if (rangeMid > price) {
      bull += w;
      reasons.push(
        `Price ${(Math.abs(distPct) * 100).toFixed(2)}% below range midpoint ${rangeMid.toFixed(2)}`,
      );
    } else if (rangeMid < price) {
      bear += w;
      reasons.push(
        `Price ${(Math.abs(distPct) * 100).toFixed(2)}% above range midpoint ${rangeMid.toFixed(2)}`,
      );
    }
  }

  if (sameStrike) {
    reasons.unshift(`Magnet and Gamma Wall share strike ${magnet} (+50% pull)`);
  }

  const score = bull - bear;
  // Scale to 0-10. A single strong nearby level (~0.93 weight) maps to ~5.
  const strength = Math.max(0, Math.min(10, Math.abs(score) * 5.5));
  const direction: PullDirection =
    Math.abs(score) < 0.05 ? "Neutral" : score > 0 ? "Bullish" : "Bearish";

  return {
    direction,
    target: direction === "Neutral" ? null : target,
    strength: Math.round(strength * 10) / 10,
    score: Math.round(score * 1000) / 1000,
    reasons,
    inputs: {
      price,
      magnet,
      gammaWall,
      rangeMid,
      sameStrike,
      magnetHitRate,
      gammaHitRate,
    },
  };
}
