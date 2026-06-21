// Auto Take-Profit Engine v1 (v2.7.0)
// Produces TP1/TP2/TP3 levels for a setup, calibrated by:
//  - distance to target
//  - regime (gamma pinning rarely overshoots; trends often do)
//  - historical target hit-rates (from regime/target analytics)
//  - wall distances
//
// Pure function — no IO. Returns expected option-value lift at each TP
// using the same intrinsic+decay model as the optimizer.

import type { ContractPick } from "@/lib/contract-optimizer-v2";

export type TakeProfitInputs = {
  side: "C" | "P";
  entry: number;
  stop: number;
  target: number;          // primary wall / magnet target
  spot: number;
  regime: string | null;
  // Historical signals (optional but improve calibration)
  targetHitRate?: number | null;        // 0..1 — how often the primary target hits
  avgOvershootPct?: number | null;      // % move beyond target on hit days
  // Optionally rank picks by expected ROI at each TP.
  currentContract?: ContractPick | null;
  // Wall distances — TP3 anchors to the next wall if it's closer than +overshoot.
  nextWallBeyondTarget?: number | null;
};

export type TakeProfitLevel = {
  label: "TP1" | "TP2" | "TP3";
  exitPrice: number;
  pctOfTarget: number;          // 0..1+
  expectedOptionValue?: number; // mid-price estimate at exit
  expectedRoiPct?: number;      // (exit - entry) / entry × 100
  notes: string;
};

export type TakeProfitPlan = {
  entry: number;
  stop: number;
  primaryTarget: number;
  levels: TakeProfitLevel[];
  riskRewardAtTp2: number;
  overshootApplied: number;     // % of target distance added to TP3
  method: string;
};

function intrinsicAt(price: number, side: "C" | "P", strike: number): number {
  if (side === "C") return Math.max(0, price - strike);
  return Math.max(0, strike - price);
}

function estimateOptionAt(
  exitPrice: number,
  spot: number,
  contract: ContractPick,
): number {
  const cur = contract.currentPremium;
  const intrinsicNow = intrinsicAt(spot, contract.contract.side, contract.contract.strike);
  const extrinsicNow = Math.max(0, cur - intrinsicNow);
  const intrinsicAtExit = intrinsicAt(exitPrice, contract.contract.side, contract.contract.strike);
  // Same heuristic as optimizer: assume 50% of DTE elapsed at exit.
  const decay = Math.sqrt(0.5);
  return intrinsicAtExit + extrinsicNow * decay;
}

export function buildTakeProfitPlan(inp: TakeProfitInputs): TakeProfitPlan {
  const dirSign = inp.side === "C" ? 1 : -1;
  const targetDistance = (inp.target - inp.entry) * dirSign;
  const safeTargetDistance = Math.max(0.01, targetDistance);

  // Regime + history determine how much overshoot to expect on TP3.
  const regime = (inp.regime ?? "").toLowerCase();
  let baseOvershootPct = 0.15;
  if (regime.includes("trend")) baseOvershootPct = 0.30;
  else if (regime.includes("gamma") || regime.includes("pinning")) baseOvershootPct = 0.05;
  else if (regime.includes("range")) baseOvershootPct = 0.10;

  // Override with historical overshoot when available.
  if (typeof inp.avgOvershootPct === "number" && isFinite(inp.avgOvershootPct)) {
    baseOvershootPct = Math.max(0, Math.min(1, inp.avgOvershootPct / 100));
  }

  const tp1 = inp.entry + safeTargetDistance * 0.33 * dirSign;
  const tp2 = inp.entry + safeTargetDistance * 0.66 * dirSign;
  let tp3 = inp.entry + safeTargetDistance * (1 + baseOvershootPct) * dirSign;
  // Cap TP3 at next wall if it's closer than the overshoot extension.
  if (typeof inp.nextWallBeyondTarget === "number") {
    const capDist = (inp.nextWallBeyondTarget - inp.entry) * dirSign;
    if (capDist > safeTargetDistance && capDist < (tp3 - inp.entry) * dirSign) {
      tp3 = inp.nextWallBeyondTarget;
    }
  }

  function buildLevel(label: TakeProfitLevel["label"], exit: number, pct: number, note: string): TakeProfitLevel {
    const lvl: TakeProfitLevel = { label, exitPrice: exit, pctOfTarget: pct, notes: note };
    if (inp.currentContract) {
      const exp = estimateOptionAt(exit, inp.spot, inp.currentContract);
      lvl.expectedOptionValue = exp;
      const cur = inp.currentContract.currentPremium;
      lvl.expectedRoiPct = cur > 0 ? ((exp - cur) / cur) * 100 : 0;
    }
    return lvl;
  }

  const hitRateNote = typeof inp.targetHitRate === "number"
    ? ` · historical target hit rate ${(inp.targetHitRate * 100).toFixed(0)}%`
    : "";

  const levels: TakeProfitLevel[] = [
    buildLevel("TP1", tp1, 0.33, `Take 33% off at 1/3 of target distance — protects R:R early.${hitRateNote}`),
    buildLevel("TP2", tp2, 0.66, `Take another 33% at 2/3 — primary risk-free runway.`),
    buildLevel("TP3", tp3, 1 + baseOvershootPct, `Trail final 33% to target + ${(baseOvershootPct * 100).toFixed(0)}% overshoot${inp.nextWallBeyondTarget ? " (capped at next wall)" : ""}.`),
  ];

  const riskDistance = Math.abs(inp.entry - inp.stop);
  const rewardAtTp2 = Math.abs(tp2 - inp.entry);
  const riskRewardAtTp2 = riskDistance > 0 ? rewardAtTp2 / riskDistance : 0;

  return {
    entry: inp.entry,
    stop: inp.stop,
    primaryTarget: inp.target,
    levels,
    riskRewardAtTp2: Number(riskRewardAtTp2.toFixed(2)),
    overshootApplied: Number((baseOvershootPct * 100).toFixed(1)),
    method: "33/66/100+overshoot (regime + historical-calibrated)",
  };
}
