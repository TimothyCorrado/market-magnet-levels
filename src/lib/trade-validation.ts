// Trade Validation Engine for 5–14 DTE SPY options.
//
// Scores bullish vs bearish bias using SPX institutional structure (high
// weight), SPY confirmation + ES futures + Net GEX (medium weight) and
// VIX direction (low weight), then applies a risk/reward sanity check
// with explicit penalties. Every factor (positive and negative) is
// returned so the UI can show the reasoning.

import type { GexStructure } from "@/lib/gex-engine";

export type ValidationFactor = {
  label: string;
  side: "bull" | "bear";
  weight: number; // signed contribution; negative = penalty
  detail?: string;
  penalty?: boolean;
};

export type RiskReward = {
  target: number;
  invalidation: number;
  reward: number;
  risk: number;
  rr: number;
} | null;

export type ValidationResult = {
  bull: number; // 0-100 final
  bear: number; // 0-100 final
  bullRaw: number;
  bearRaw: number;
  bullPenalties: number; // negative or 0
  bearPenalties: number; // negative or 0
  recommendation: "Calls Favored" | "Puts Favored" | "Neutral / No Edge";
  directionalBias: "Bullish" | "Bearish" | "Mixed";
  tradeQuality: "Good" | "Poor" | "Wait for Better Entry" | "No Edge";
  tradeQualityNote: string;
  confidence: number;
  bullReasons: ValidationFactor[];
  bearReasons: ValidationFactor[];
  mostImportantLevel: { label: string; price: number } | null;
  invalidationLevel: number | null;
  targetLevel: number | null;
  bullRR: RiskReward;
  bearRR: RiskReward;
  bullRRError: string | null;
  bearRRError: string | null;
  bullTargetMissing: boolean;
  bearTargetMissing: boolean;
  session: "premarket" | "regular";
  breakConfirmed: boolean;
  dataOk: boolean;
};


type Inputs = {
  spot: number | null;
  spyGex: GexStructure | null;
  spxOnSpy: GexStructure | null;
  esChange?: number | null;
  vixChange?: number | null;
  vwap?: number | null;
  ema9?: number | null;
  session?: "premarket" | "regular";
  breakConfirmed?: boolean;
};

// Confluence tolerance in SPY points for an SPX→SPY level to be treated
// as "agreeing" with the SPY-native level.
const CONFLUENCE_TOL = 1.0;

export function validateTrade({
  spot,
  spyGex,
  spxOnSpy,
  esChange,
  vixChange,
  vwap,
  ema9,
  session = "regular",
  breakConfirmed = false,
}: Inputs): ValidationResult {
  const bull: ValidationFactor[] = [];
  const bear: ValidationFactor[] = [];
  const isPremarket = session === "premarket";
  // In premarket, scale "break-of-level" weights (i.e. price already on the
  // bearish side of a flip/wall, or above a wall) by 50%.
  const breakScale = isPremarket ? 0.5 : 1;
  const breakSuffix = isPremarket ? " (Warning — premarket)" : "";


  const dataOk = !!spot && (!!spyGex || !!spxOnSpy);
  if (!dataOk) {
    return {
      bull: 0,
      bear: 0,
      bullRaw: 0,
      bearRaw: 0,
      bullPenalties: 0,
      bearPenalties: 0,
      recommendation: "Neutral / No Edge",
      directionalBias: "Mixed",
      tradeQuality: "No Edge",
      tradeQualityNote: "Data unavailable",
      confidence: 0,
      bullReasons: [],
      bearReasons: [],
      mostImportantLevel: null,
      invalidationLevel: null,
      targetLevel: null,
      bullRR: null,
      bearRR: null,
      bullRRError: null,
      bearRRError: null,
      bullTargetMissing: false,
      bearTargetMissing: false,
      session,
      breakConfirmed,
      dataOk: false,
    };
  }

  const s = spot as number;

  // ---------- HIGH WEIGHT: SPX institutional ----------
  if (spxOnSpy) {
    const flip = spxOnSpy.gammaFlip;
    if (flip != null) {
      if (s > flip) {
        bull.push({
          label: "Price above SPX Gamma Flip",
          side: "bull",
          weight: 15,
          detail: `Spot ${s.toFixed(2)} > flip ${flip.toFixed(2)} — dealers long gamma`,
        });
      } else if (s < flip) {
        bear.push({
          label: "Price below SPX Gamma Flip",
          side: "bear",
          weight: 15,
          detail: `Spot ${s.toFixed(2)} < flip ${flip.toFixed(2)} — dealers short gamma`,
        });
      }
    }

    const gw = spxOnSpy.gammaWall;
    if (gw != null) {
      if (gw > s) {
        bull.push({
          label: "SPX Gamma Wall above price",
          side: "bull",
          weight: 15,
          detail: `Magnet at ${gw.toFixed(2)}`,
        });
      } else if (gw < s) {
        bear.push({
          label: "SPX Gamma Wall below price",
          side: "bear",
          weight: 15,
          detail: `Magnet at ${gw.toFixed(2)}`,
        });
      }
    }

    const cw = spxOnSpy.callWall;
    if (cw != null) {
      if (cw > s) {
        bull.push({
          label: "SPX Call Wall above (room to target)",
          side: "bull",
          weight: 10,
          detail: `${(cw - s).toFixed(2)} pts upside before resistance`,
        });
      } else {
        bear.push({
          label: "SPX Call Wall acting as resistance",
          side: "bear",
          weight: 10,
          detail: `${cw.toFixed(2)} capping`,
        });
      }
    }

    const pw = spxOnSpy.putWall;
    if (pw != null) {
      if (pw < s) {
        bull.push({
          label: "SPX Put Wall below (support)",
          side: "bull",
          weight: 10,
          detail: `${(s - pw).toFixed(2)} pts of support buffer`,
        });
      } else {
        bear.push({
          label: "SPX Put Wall below price as downside target",
          side: "bear",
          weight: 10,
          detail: `${pw.toFixed(2)} target`,
        });
      }
    }

    // SPX↔SPY confluence
    if (spyGex) {
      const upPairs: Array<[number | null, number | null, string]> = [
        [spxOnSpy.gammaWall, spyGex.gammaWall, "Gamma Wall"],
        [spxOnSpy.callWall, spyGex.callWall, "Call Wall"],
      ];
      const downPairs: Array<[number | null, number | null, string]> = [
        [spxOnSpy.putWall, spyGex.putWall, "Put Wall"],
        [spxOnSpy.gammaFlip, spyGex.gammaFlip, "Gamma Flip"],
      ];

      let upConf = 0;
      const upLabels: string[] = [];
      for (const [a, b, l] of upPairs) {
        if (a != null && b != null && a > s && Math.abs(a - b) <= CONFLUENCE_TOL) {
          upConf++;
          upLabels.push(l);
        }
      }
      if (upConf > 0) {
        bull.push({
          label: "SPX→SPY Gamma Wall confluence (upside)",
          side: "bull",
          weight: 15,
          detail: upLabels.join(", "),
        });
      }
      // Call wall confluence specifically
      if (
        spxOnSpy.callWall != null &&
        spyGex.callWall != null &&
        spxOnSpy.callWall > s &&
        Math.abs(spxOnSpy.callWall - spyGex.callWall) <= CONFLUENCE_TOL
      ) {
        bull.push({
          label: "SPX→SPY Call Wall confluence",
          side: "bull",
          weight: 10,
          detail: `${spxOnSpy.callWall.toFixed(2)} ≈ ${spyGex.callWall.toFixed(2)}`,
        });
      }

      let downConf = 0;
      const downLabels: string[] = [];
      for (const [a, b, l] of downPairs) {
        if (a != null && b != null && a < s && Math.abs(a - b) <= CONFLUENCE_TOL) {
          downConf++;
          downLabels.push(l);
        }
      }
      if (downConf > 0) {
        bear.push({
          label: "SPX→SPY confluence (downside)",
          side: "bear",
          weight: 15,
          detail: downLabels.join(", "),
        });
      }
    }
  }

  // ---------- MEDIUM WEIGHT: SPY + ES + Net GEX ----------
  if (spyGex) {
    if (spyGex.totalGEX != null) {
      if (spyGex.totalGEX > 0) {
        bull.push({
          label: "Net GEX positive",
          side: "bull",
          weight: 10,
          detail: "Vol-suppressive regime",
        });
      } else {
        bear.push({
          label: "Net GEX negative",
          side: "bear",
          weight: 10,
          detail: "Vol-expansive regime",
        });
      }
    }

    if (spyGex.gammaFlip != null) {
      if (s > spyGex.gammaFlip) {
        bull.push({
          label: "Above SPY Gamma Flip",
          side: "bull",
          weight: 8,
          detail: `Flip ${spyGex.gammaFlip.toFixed(2)}`,
        });
      } else if (s < spyGex.gammaFlip) {
        bear.push({
          label: "Below SPY Gamma Flip",
          side: "bear",
          weight: 8,
          detail: `Flip ${spyGex.gammaFlip.toFixed(2)}`,
        });
      }
    }

    if (spyGex.callWall != null) {
      if (spyGex.callWall > s) {
        bull.push({
          label: "SPY Call Wall above",
          side: "bull",
          weight: 6,
          detail: `${spyGex.callWall.toFixed(2)}`,
        });
      } else {
        bear.push({
          label: "SPY Call Wall acting as resistance",
          side: "bear",
          weight: 6,
          detail: `${spyGex.callWall.toFixed(2)}`,
        });
      }
    }
    if (spyGex.putWall != null) {
      if (spyGex.putWall < s) {
        bull.push({
          label: "SPY Put Wall below (support)",
          side: "bull",
          weight: 6,
          detail: `${spyGex.putWall.toFixed(2)}`,
        });
      } else {
        bear.push({
          label: "SPY Put Wall as downside target",
          side: "bear",
          weight: 6,
          detail: `${spyGex.putWall.toFixed(2)}`,
        });
      }
    }
  }

  if (typeof esChange === "number" && Number.isFinite(esChange)) {
    if (esChange > 0.05)
      bull.push({
        label: "ES futures green",
        side: "bull",
        weight: 8,
        detail: `${esChange.toFixed(2)}%`,
      });
    else if (esChange < -0.05)
      bear.push({
        label: "ES futures red",
        side: "bear",
        weight: 8,
        detail: `${esChange.toFixed(2)}%`,
      });
  }

  // ---------- LOW WEIGHT ----------
  if (typeof vixChange === "number" && Number.isFinite(vixChange)) {
    if (vixChange < -0.3)
      bull.push({
        label: "VIX falling",
        side: "bull",
        weight: 5,
        detail: `${vixChange.toFixed(2)}%`,
      });
    else if (vixChange > 0.3)
      bear.push({
        label: "VIX rising",
        side: "bear",
        weight: 5,
        detail: `${vixChange.toFixed(2)}%`,
      });
  }

  if (typeof vwap === "number" && Number.isFinite(vwap)) {
    if (s > vwap)
      bull.push({ label: "Price above VWAP", side: "bull", weight: 5, detail: vwap.toFixed(2) });
    else if (s < vwap)
      bear.push({ label: "Price below VWAP", side: "bear", weight: 5, detail: vwap.toFixed(2) });
  }
  if (typeof ema9 === "number" && Number.isFinite(ema9)) {
    if (s > ema9)
      bull.push({ label: "Price above 9 EMA", side: "bull", weight: 5, detail: ema9.toFixed(2) });
    else if (s < ema9)
      bear.push({ label: "Price below 9 EMA", side: "bear", weight: 5, detail: ema9.toFixed(2) });
  }

  // ---------- PREMARKET BREAK-PENALTY SCALING ----------
  // Identify "level break" factors (price on the wrong side of a flip, or
  // a wall broken / acting against the holder). In premarket these are
  // halved and re-labelled as warnings instead of confirmed signals.
  const breakLabelHints = [
    "Below SPX Gamma Flip",
    "Above SPX Gamma Flip",
    "Below SPY Gamma Flip",
    "Above SPY Gamma Flip",
    "SPX Call Wall acting as resistance",
    "SPY Call Wall acting as resistance",
    "SPX Put Wall below price as downside target",
    "SPY Put Wall as downside target",
    "SPX Gamma Wall above price",
    "SPX Gamma Wall below price",
  ];
  if (isPremarket) {
    const scale = (arr: ValidationFactor[]) => {
      for (const f of arr) {
        if (f.penalty) continue;
        if (breakLabelHints.some((h) => f.label.startsWith(h))) {
          f.weight = Math.round(f.weight * breakScale);
          f.label = `${f.label}${breakSuffix}`;
        }
      }
    };
    scale(bull);
    scale(bear);
  }

  // ---------- RISK / REWARD ----------
  // Bullish targets: STRICTLY above current price.
  const bullTargetPool = [
    spxOnSpy?.gammaWall,
    spxOnSpy?.callWall,
    spyGex?.callWall,
    spyGex?.gammaWall,
  ].filter((x): x is number => typeof x === "number" && x > s);
  // Bearish targets: STRICTLY below current price.
  const bearTargetPool = [
    spxOnSpy?.putWall,
    spxOnSpy?.gammaWall,
    spyGex?.putWall,
    spyGex?.gammaWall,
  ].filter((x): x is number => typeof x === "number" && x < s);
  // Bullish invalidation: nearest support BELOW spot.
  const bullInvalPool = [
    spxOnSpy?.gammaFlip,
    spyGex?.gammaFlip,
    spxOnSpy?.putWall,
    spyGex?.putWall,
  ].filter((x): x is number => typeof x === "number" && x < s);
  // Bearish invalidation: nearest resistance ABOVE spot.
  const bearInvalPool = [
    spxOnSpy?.gammaFlip,
    spyGex?.gammaFlip,
    spxOnSpy?.callWall,
    spyGex?.callWall,
  ].filter((x): x is number => typeof x === "number" && x > s);

  const bullTarget = bullTargetPool.length ? Math.min(...bullTargetPool) : null;
  const bullInval = bullInvalPool.length ? Math.max(...bullInvalPool) : null;
  const bearTarget = bearTargetPool.length ? Math.max(...bearTargetPool) : null;
  const bearInval = bearInvalPool.length ? Math.min(...bearInvalPool) : null;

  const bullTargetMissing = bullTarget == null;
  const bearTargetMissing = bearTarget == null;

  let bullRR: RiskReward = null;
  let bullRRError: string | null = null;
  if (bullTarget != null && bullInval != null) {
    const reward = bullTarget - s;
    const risk = s - bullInval;
    if (reward > 0 && risk > 0) {
      bullRR = { target: bullTarget, invalidation: bullInval, reward, risk, rr: reward / risk };
    } else {
      bullRRError = "Invalid risk/reward calculation";
    }
  }
  let bearRR: RiskReward = null;
  let bearRRError: string | null = null;
  if (bearTarget != null && bearInval != null) {
    const reward = s - bearTarget;
    const risk = bearInval - s;
    if (reward > 0 && risk > 0) {
      bearRR = { target: bearTarget, invalidation: bearInval, reward, risk, rr: reward / risk };
    } else {
      bearRRError = "Invalid risk/reward calculation";
    }
  }

  // ---------- PENALTIES ----------
  if (bullTargetMissing) {
    bull.push({
      label: "Penalty: No valid upside target found",
      side: "bull",
      weight: -20,
      detail: "No structural level above current price",
      penalty: true,
    });
  }
  if (bearTargetMissing) {
    bear.push({
      label: "Penalty: No valid downside target found",
      side: "bear",
      weight: -20,
      detail: "No structural level below current price",
      penalty: true,
    });
  }
  if (bullRRError) {
    bull.push({
      label: "Penalty: Invalid risk/reward calculation",
      side: "bull",
      weight: -20,
      detail: bullRRError,
      penalty: true,
    });
  }
  if (bearRRError) {
    bear.push({
      label: "Penalty: Invalid risk/reward calculation",
      side: "bear",
      weight: -20,
      detail: bearRRError,
      penalty: true,
    });
  }
  if (bullRR) {
    if (bullRR.reward < 1.0)
      bull.push({ label: "Penalty: Upside target too close", side: "bull", weight: -20, detail: `Reward only ${bullRR.reward.toFixed(2)} pt`, penalty: true });
    else if (bullRR.reward <= 2.0)
      bull.push({ label: "Penalty: Limited upside room", side: "bull", weight: -10, detail: `Reward ${bullRR.reward.toFixed(2)} pt`, penalty: true });
    if (bullRR.rr < 1.5)
      bull.push({ label: "Penalty: Poor bullish risk/reward", side: "bull", weight: -15, detail: `R:R ${bullRR.rr.toFixed(2)}`, penalty: true });
    else if (bullRR.rr <= 2.0)
      bull.push({ label: "Penalty: Marginal bullish risk/reward", side: "bull", weight: -8, detail: `R:R ${bullRR.rr.toFixed(2)}`, penalty: true });
  }
  if (bearRR) {
    if (bearRR.reward < 1.0)
      bear.push({ label: "Penalty: Downside target too close", side: "bear", weight: -20, detail: `Reward only ${bearRR.reward.toFixed(2)} pt`, penalty: true });
    else if (bearRR.reward <= 2.0)
      bear.push({ label: "Penalty: Limited downside room", side: "bear", weight: -10, detail: `Reward ${bearRR.reward.toFixed(2)} pt`, penalty: true });
    if (bearRR.rr < 1.5)
      bear.push({ label: "Penalty: Poor bearish risk/reward", side: "bear", weight: -15, detail: `R:R ${bearRR.rr.toFixed(2)}`, penalty: true });
    else if (bearRR.rr <= 2.0)
      bear.push({ label: "Penalty: Marginal bearish risk/reward", side: "bear", weight: -8, detail: `R:R ${bearRR.rr.toFixed(2)}`, penalty: true });
  }

  const bullRaw = bull.filter((f) => !f.penalty).reduce((a, f) => a + f.weight, 0);
  const bearRaw = bear.filter((f) => !f.penalty).reduce((a, f) => a + f.weight, 0);
  const bullPenalties = bull.filter((f) => f.penalty).reduce((a, f) => a + f.weight, 0); // ≤ 0
  const bearPenalties = bear.filter((f) => f.penalty).reduce((a, f) => a + f.weight, 0);
  const bullScore = Math.max(0, Math.min(100, bullRaw + bullPenalties));
  const bearScore = Math.max(0, Math.min(100, bearRaw + bearPenalties));

  let recommendation: ValidationResult["recommendation"] = "Neutral / No Edge";
  const diff = bullScore - bearScore;
  // Block recommendation when target is missing or RR is invalid for that
  // side — those setups cannot be traded responsibly.
  const bullEligible = !bullTargetMissing && bullRR != null;
  const bearEligible = !bearTargetMissing && bearRR != null;
  if (diff >= 15 && bullScore >= 40 && bullEligible) recommendation = "Calls Favored";
  else if (diff <= -15 && bearScore >= 40 && bearEligible) recommendation = "Puts Favored";

  // Premarket guard: do not flip to a directional recommendation purely on
  // thin-volume premarket levels unless break has been confirmed in RTH or
  // the bias is overwhelming.
  if (
    isPremarket &&
    !breakConfirmed &&
    recommendation !== "Neutral / No Edge" &&
    !(Math.max(bullScore, bearScore) >= 60 && Math.abs(diff) >= 25)
  ) {
    recommendation = "Neutral / No Edge";
  }

  let mostImportant: ValidationResult["mostImportantLevel"] = null;
  if (spxOnSpy?.gammaWall != null)
    mostImportant = { label: "SPX Gamma Wall (SPY eq)", price: spxOnSpy.gammaWall };
  else if (spxOnSpy?.gammaFlip != null)
    mostImportant = { label: "SPX Gamma Flip (SPY eq)", price: spxOnSpy.gammaFlip };
  else if (spyGex?.gammaWall != null)
    mostImportant = { label: "SPY Gamma Wall", price: spyGex.gammaWall };

  let invalidation: number | null = null;
  let target: number | null = null;
  if (recommendation === "Calls Favored" && bullRR) {
    invalidation = bullRR.invalidation;
    target = bullRR.target;
  } else if (recommendation === "Puts Favored" && bearRR) {
    invalidation = bearRR.invalidation;
    target = bearRR.target;
  } else {
    if (bullScore >= bearScore && bullRR) {
      invalidation = bullRR.invalidation;
      target = bullRR.target;
    } else if (bearRR) {
      invalidation = bearRR.invalidation;
      target = bearRR.target;
    }
  }

  const sortReasons = (arr: ValidationFactor[]) =>
    arr.sort((a, b) => {
      if (!!a.penalty !== !!b.penalty) return a.penalty ? 1 : -1;
      return Math.abs(b.weight) - Math.abs(a.weight);
    });

  // Directional bias is raw-score driven (which side has the structural
  // edge before R/R penalties), while trade quality reflects whether the
  // leading side has a clean, tradeable setup.
  let directionalBias: ValidationResult["directionalBias"] = "Mixed";
  const rawDiff = bullRaw - bearRaw;
  if (Math.max(bullRaw, bearRaw) < 25 || Math.abs(rawDiff) < 10) directionalBias = "Mixed";
  else if (rawDiff > 0) directionalBias = "Bullish";
  else directionalBias = "Bearish";

  const leadingPenalty = directionalBias === "Bullish" ? bullPenalties : bearPenalties;
  const leadingRR = directionalBias === "Bullish" ? bullRR : bearRR;
  const leadingMissing =
    directionalBias === "Bullish" ? bullTargetMissing : bearTargetMissing;

  let tradeQuality: ValidationResult["tradeQuality"] = "No Edge";
  let tradeQualityNote = "";
  if (directionalBias === "Mixed") {
    if (Math.max(bullScore, bearScore) < 40) {
      tradeQuality = "No Edge";
      tradeQualityNote = "Both sides weak";
    } else {
      tradeQuality = "Wait for Better Entry";
      tradeQualityNote = "Conflicting structure";
    }
  } else if (leadingMissing || !leadingRR) {
    tradeQuality = "Poor";
    tradeQualityNote = leadingMissing ? "No valid target" : "Invalid R/R";
  } else if (leadingPenalty <= -20 || leadingRR.rr < 1.5) {
    tradeQuality = "Wait for Better Entry";
    tradeQualityNote = `Poor R/R — R:R ${leadingRR.rr.toFixed(2)}`;
  } else if (leadingPenalty <= -8 || leadingRR.rr < 2) {
    tradeQuality = "Wait for Better Entry";
    tradeQualityNote = `Marginal R/R ${leadingRR.rr.toFixed(2)}`;
  } else {
    tradeQuality = "Good";
    tradeQualityNote = `R:R ${leadingRR.rr.toFixed(2)}`;
  }

  return {
    bull: bullScore,
    bear: bearScore,
    bullRaw,
    bearRaw,
    bullPenalties,
    bearPenalties,
    recommendation,
    directionalBias,
    tradeQuality,
    tradeQualityNote,
    confidence: Math.max(bullScore, bearScore),
    bullReasons: sortReasons(bull),
    bearReasons: sortReasons(bear),
    mostImportantLevel: mostImportant,
    invalidationLevel: invalidation,
    targetLevel: target,
    bullRR,
    bearRR,
    bullRRError,
    bearRRError,
    bullTargetMissing,
    bearTargetMissing,
    session,
    breakConfirmed,
    dataOk: true,
  };
}


