// Position Sizing Assistant (v2.8.0)
// Pure helper that takes a contract pick + account inputs and returns sizing.
// The Contract Optimizer v2 already does this inline when account inputs are
// supplied, but the PSA is exposed as a standalone module so callers (TCC,
// AI Review, future UI controls) can size ANY contract without re-running
// the optimizer.

export type PositionSizingInputs = {
  accountSize: number;       // $
  riskPerTradePct: number;   // 0..1   (e.g. 0.02 = 2%)
  maxCapital?: number;       // $ hard cap on capital deployed
  currentPremium: number;    // $ option mid (per share)
  expectedPremiumAtTarget: number; // $ from optimizer
};

export type PositionSizingResult = {
  recommendedContracts: number;
  capitalRequired: number;
  maxLossDollars: number;     // worst-case = full premium loss
  expectedGainDollars: number;
  expectedRoiPct: number;
  rationale: string;
};

export function computePositionSizing(inp: PositionSizingInputs): PositionSizingResult {
  const perContractCost = Math.max(0, inp.currentPremium) * 100;
  const perContractGain = Math.max(0, inp.expectedPremiumAtTarget - inp.currentPremium) * 100;

  if (perContractCost <= 0 || inp.accountSize <= 0 || inp.riskPerTradePct <= 0) {
    return {
      recommendedContracts: 0,
      capitalRequired: 0,
      maxLossDollars: 0,
      expectedGainDollars: 0,
      expectedRoiPct: 0,
      rationale: "Insufficient inputs (need account size, risk %, and a positive premium).",
    };
  }

  const riskBudget = inp.accountSize * inp.riskPerTradePct;
  const capCap = inp.maxCapital ?? Infinity;
  const dollarBudget = Math.min(riskBudget, capCap);
  const recommendedContracts = Math.max(0, Math.floor(dollarBudget / perContractCost));
  const capitalRequired = recommendedContracts * perContractCost;
  const maxLoss = capitalRequired; // worst-case = expire worthless
  const expectedGain = recommendedContracts * perContractGain;
  const roi = capitalRequired > 0 ? (expectedGain / capitalRequired) * 100 : 0;

  return {
    recommendedContracts,
    capitalRequired,
    maxLossDollars: maxLoss,
    expectedGainDollars: expectedGain,
    expectedRoiPct: roi,
    rationale: `Risk budget = $${riskBudget.toFixed(0)} (${(inp.riskPerTradePct * 100).toFixed(1)}% of $${inp.accountSize.toFixed(0)}). Per-contract risk = $${perContractCost.toFixed(0)}. ${recommendedContracts} contract${recommendedContracts === 1 ? "" : "s"} fits inside that budget${inp.maxCapital ? ` (capital cap $${inp.maxCapital.toFixed(0)})` : ""}.`,
  };
}
