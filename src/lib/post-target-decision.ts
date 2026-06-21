// Post-Target Decision Engine (v2.8.0)
// After the primary target hits, what's the best next action?
//   - Reverse: high-conviction opposite trade
//   - Continue: trend continuation past target
//   - Stand Aside: no edge / data conflicts
//
// Inputs come from existing engines (no new IO).
// Deliberately conservative — defaults to Stand Aside.

export type PostTargetInputs = {
  regime: string | null;
  side: "C" | "P";
  spot: number;
  target: number;
  // Wall structure beyond the hit target
  nextWallBeyondTarget: number | null;
  oppositeWallNearby: number | null; // e.g. for a call target hit, the next Put wall
  // SPX confirmation alignment (-10..+10)
  spxAlignment: number | null;
  // Historical
  regimeWinRate: number | null;       // 0..100
  regimeAvgOvershootPct: number | null; // %
  historicalSampleSize: number;
};

export type PostTargetDecision = {
  action: "REVERSE" | "CONTINUE" | "STAND_ASIDE";
  confidence: number; // 0..100
  rationale: string[];
  nextEntry: number | null;
  nextStop: number | null;
  nextTarget: number | null;
};

export function decidePostTarget(inp: PostTargetInputs): PostTargetDecision {
  const reasons: string[] = [];
  const regime = (inp.regime ?? "").toLowerCase();
  const dirSign = inp.side === "C" ? 1 : -1;

  // Score continuation
  let continueScore = 0;
  if (regime.includes("trend")) { continueScore += 35; reasons.push("Regime is trending → momentum favors continuation"); }
  if ((inp.regimeAvgOvershootPct ?? 0) > 20) { continueScore += 15; reasons.push(`Historical avg overshoot ${inp.regimeAvgOvershootPct?.toFixed(0)}% supports running past target`); }
  if (inp.spxAlignment !== null && inp.spxAlignment * dirSign > 3) { continueScore += 15; reasons.push("SPX confirmation still aligned with current direction"); }
  if (inp.nextWallBeyondTarget !== null) {
    const distToNextWall = Math.abs(inp.nextWallBeyondTarget - inp.spot);
    const distToTarget = Math.abs(inp.target - inp.spot);
    if (distToNextWall > distToTarget * 0.3) { continueScore += 10; reasons.push("Clear runway to next wall beyond target"); }
  }

  // Score reversal
  let reverseScore = 0;
  if (regime.includes("range") || regime.includes("gamma") || regime.includes("pinning")) {
    reverseScore += 30;
    reasons.push("Range / gamma-pinning regime favors mean-reversion after target");
  }
  if (inp.oppositeWallNearby !== null) {
    const distOpposite = Math.abs(inp.oppositeWallNearby - inp.spot);
    const distTarget = Math.abs(inp.target - inp.spot);
    if (distOpposite < distTarget * 2) { reverseScore += 20; reasons.push("Opposite wall nearby — reversal magnet present"); }
  }
  if (inp.spxAlignment !== null && inp.spxAlignment * dirSign < -3) { reverseScore += 15; reasons.push("SPX confirmation flipped against current direction"); }

  // Penalise both when sample too small
  let confidenceCap = 100;
  if (inp.historicalSampleSize < 10) {
    confidenceCap = 50;
    reasons.push(`Small historical sample (${inp.historicalSampleSize}) — capping confidence at 50`);
  } else if (inp.historicalSampleSize < 30) {
    confidenceCap = 75;
  }
  if ((inp.regimeWinRate ?? 50) >= 60) reasons.push(`Regime win-rate ${inp.regimeWinRate?.toFixed(0)}% supports follow-through`);

  let action: PostTargetDecision["action"] = "STAND_ASIDE";
  let conf = 0;
  if (continueScore >= reverseScore + 15 && continueScore >= 40) {
    action = "CONTINUE";
    conf = Math.min(continueScore, confidenceCap);
  } else if (reverseScore >= continueScore + 15 && reverseScore >= 40) {
    action = "REVERSE";
    conf = Math.min(reverseScore, confidenceCap);
  } else {
    action = "STAND_ASIDE";
    conf = Math.min(40, confidenceCap);
    reasons.push("No clear edge in either direction — Stand Aside is the highest-EV action");
  }

  // Suggest next trade plan (continuation: next wall as target; reversal: opposite wall)
  let nextEntry: number | null = null;
  let nextStop: number | null = null;
  let nextTarget: number | null = null;
  if (action === "CONTINUE" && inp.nextWallBeyondTarget !== null) {
    nextEntry = inp.target;
    nextStop = inp.spot - dirSign * Math.abs(inp.target - inp.spot) * 0.25;
    nextTarget = inp.nextWallBeyondTarget;
  } else if (action === "REVERSE" && inp.oppositeWallNearby !== null) {
    nextEntry = inp.target;
    nextStop = inp.target + dirSign * Math.abs(inp.target - inp.spot) * 0.25;
    nextTarget = inp.oppositeWallNearby;
  }

  return { action, confidence: Math.round(conf), rationale: reasons, nextEntry, nextStop, nextTarget };
}
