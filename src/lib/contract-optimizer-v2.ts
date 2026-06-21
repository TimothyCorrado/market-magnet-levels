// Target-Based Contract Optimizer v2 (v2.7.0)
// Replaces the delta-only picker with one that ranks contracts by the
// expected dollar/ROI gain IF the price reaches the trade target.
//
// All inputs are already produced elsewhere (option chain + planner target).
// Pure function — no IO.

export type RawContract = {
  strike: number;
  side: "C" | "P";
  bid?: number | null;
  ask?: number | null;
  mid?: number | null;
  iv?: number | null;
  delta?: number | null;
  openInterest?: number | null;
  volume?: number | null;
  expiration?: string;
};

export type OptimizerInputs = {
  side: "C" | "P";
  spot: number;
  targetPrice: number;
  expectedMove: number;     // ± expected move in price units
  probability: number;      // 0..1 probability target hits before expiry
  daysToExpiration: number; // calendar days
  contracts: RawContract[];
  // Optional position sizing inputs (Part 4)
  accountSize?: number;     // $
  maxRiskPct?: number;      // 0..1
  maxCapital?: number;      // $ cap
};

export type ContractPick = {
  contract: RawContract;
  currentPremium: number;       // entry premium (mid)
  estimatedPremiumAtTarget: number;
  expectedDollarGain: number;   // (estPrem - curPrem) * 100
  expectedRoi: number;          // (estPrem - curPrem) / curPrem
  probabilityScore: number;     // 0..1 — bias toward higher prob
  riskAdjustedScore: number;    // ROI * probability
  // Position sizing (only set when account inputs are provided)
  contractsToBuy?: number;
  capitalRequired?: number;
  maxRiskDollars?: number;
  expectedGainDollars?: number;
};

export type OptimizerOutput = {
  bestRoi: ContractPick | null;
  bestRiskAdjusted: ContractPick | null;
  bestProbability: ContractPick | null;
  ranked: ContractPick[];
  diagnostics: {
    sampledCount: number;
    rejectedNoPremium: number;
    rejectedExpired: number;
    targetMovePct: number;
    method: "intrinsic+decay";
  };
};

function midOf(c: RawContract): number {
  if (typeof c.mid === "number" && c.mid > 0) return c.mid;
  const b = c.bid ?? 0;
  const a = c.ask ?? 0;
  if (b > 0 && a > 0) return (b + a) / 2;
  return Math.max(b, a, 0);
}

function intrinsicAt(price: number, c: RawContract): number {
  if (c.side === "C") return Math.max(0, price - c.strike);
  return Math.max(0, c.strike - price);
}

/**
 * Estimate the premium when spot reaches `targetPrice`.
 *
 * Model (transparent so users/AI can audit):
 *   - intrinsic at target
 *   - + residual extrinsic = currentExtrinsic × sqrt(remainingDte / dte)
 *
 * This is a deliberately simple decay model — accurate enough for ranking
 * relative ROI between strikes/expirations of the same underlying. Not a
 * Black-Scholes price.
 */
function estimatePremiumAtTarget(c: RawContract, inp: OptimizerInputs): number {
  const cur = midOf(c);
  const intrinsicNow = intrinsicAt(inp.spot, c);
  const extrinsicNow = Math.max(0, cur - intrinsicNow);
  const intrinsicTarget = intrinsicAt(inp.targetPrice, c);
  // Assume target reached at ~50% of remaining DTE (a heuristic).
  const dte = Math.max(1, inp.daysToExpiration);
  const remaining = Math.max(0.5, dte * 0.5);
  const decay = Math.sqrt(remaining / dte);
  const extrinsicAtTarget = extrinsicNow * decay;
  return intrinsicTarget + extrinsicAtTarget;
}

export function optimizeContracts(inp: OptimizerInputs): OptimizerOutput {
  let rejectedNoPremium = 0;
  let rejectedExpired = 0;

  const candidates: ContractPick[] = [];
  for (const c of inp.contracts) {
    if (c.side !== inp.side) continue;
    const cur = midOf(c);
    if (cur <= 0) { rejectedNoPremium++; continue; }
    if (inp.daysToExpiration <= 0) { rejectedExpired++; continue; }

    const est = estimatePremiumAtTarget(c, inp);
    const expectedDollarGain = (est - cur) * 100;
    const expectedRoi = (est - cur) / cur;
    // Probability score favors at-the-money to slightly-OTM contracts (where
    // the target most plausibly converts). Use distance from target as proxy.
    const distAtTarget = Math.abs(c.strike - inp.targetPrice);
    const probabilityScore = Math.max(0, 1 - distAtTarget / Math.max(1, inp.expectedMove * 2));
    const riskAdjusted = expectedRoi * Math.min(1, inp.probability) * (0.5 + 0.5 * probabilityScore);

    const pick: ContractPick = {
      contract: c,
      currentPremium: cur,
      estimatedPremiumAtTarget: est,
      expectedDollarGain,
      expectedRoi,
      probabilityScore,
      riskAdjustedScore: riskAdjusted,
    };

    if (inp.accountSize && inp.maxRiskPct) {
      const maxRiskDollars = Math.min(
        inp.accountSize * inp.maxRiskPct,
        inp.maxCapital ?? Infinity,
      );
      // 1 contract risks `cur * 100` (full premium loss).
      const perContractRisk = cur * 100;
      const contractsToBuy = Math.max(0, Math.floor(maxRiskDollars / perContractRisk));
      pick.contractsToBuy = contractsToBuy;
      pick.capitalRequired = contractsToBuy * cur * 100;
      pick.maxRiskDollars = contractsToBuy * cur * 100;
      pick.expectedGainDollars = contractsToBuy * expectedDollarGain;
    }

    candidates.push(pick);
  }

  const byRoi = [...candidates].sort((a, b) => b.expectedRoi - a.expectedRoi);
  const byRisk = [...candidates].sort((a, b) => b.riskAdjustedScore - a.riskAdjustedScore);
  const byProb = [...candidates].sort((a, b) => b.probabilityScore - a.probabilityScore);

  const targetMovePct = inp.spot > 0
    ? ((inp.targetPrice - inp.spot) / inp.spot) * 100
    : 0;

  return {
    bestRoi: byRoi[0] ?? null,
    bestRiskAdjusted: byRisk[0] ?? null,
    bestProbability: byProb[0] ?? null,
    ranked: byRisk.slice(0, 10),
    diagnostics: {
      sampledCount: candidates.length,
      rejectedNoPremium,
      rejectedExpired,
      targetMovePct,
      method: "intrinsic+decay",
    },
  };
}
