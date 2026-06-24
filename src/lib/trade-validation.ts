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
  bull: number; // 0-100
  bear: number; // 0-100
  recommendation: "Calls Favored" | "Puts Favored" | "Neutral / No Edge";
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
      recommendation: "Neutral / No Edge",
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

  // ---------- RISK / REWARD ----------
  // Pick the nearest level above/below current price from each pool.
  const upsideLevels = [
    spxOnSpy?.gammaWall,
    spxOnSpy?.callWall,
    spyGex?.callWall,
    spyGex?.gammaWall,
  ].filter((x): x is number => typeof x === "number" && x > s);
  const downsideLevels = [
    spxOnSpy?.putWall,
    spxOnSpy?.gammaWall,
    spyGex?.putWall,
    spyGex?.gammaWall,
  ].filter((x): x is number => typeof x === "number" && x < s);
  const upsideSupports = [
    spxOnSpy?.gammaFlip,
    spyGex?.gammaFlip,
    spxOnSpy?.putWall,
    spyGex?.putWall,
  ].filter((x): x is number => typeof x === "number" && x < s);
  const downsideResist = [
    spxOnSpy?.gammaFlip,
    spyGex?.gammaFlip,
    spxOnSpy?.callWall,
    spyGex?.callWall,
  ].filter((x): x is number => typeof x === "number" && x > s);

  const bullTarget = upsideLevels.length ? Math.min(...upsideLevels) : null;
  const bullInval = upsideSupports.length ? Math.max(...upsideSupports) : null;
  const bearTarget = downsideLevels.length ? Math.max(...downsideLevels) : null;
  const bearInval = downsideResist.length ? Math.min(...downsideResist) : null;

  let bullRR: RiskReward = null;
  if (bullTarget != null && bullInval != null) {
    const reward = bullTarget - s;
    const risk = s - bullInval;
    if (risk > 0 && reward > 0) {
      bullRR = { target: bullTarget, invalidation: bullInval, reward, risk, rr: reward / risk };
    }
  }
  let bearRR: RiskReward = null;
  if (bearTarget != null && bearInval != null) {
    const reward = s - bearTarget;
    const risk = bearInval - s;
    if (risk > 0 && reward > 0) {
      bearRR = { target: bearTarget, invalidation: bearInval, reward, risk, rr: reward / risk };
    }
  }

  // ---------- PENALTIES ----------
  if (bullRR) {
    if (bullRR.reward < 1.0) {
      bull.push({
        label: "Penalty: Upside target too close",
        side: "bull",
        weight: -20,
        detail: `Reward only ${bullRR.reward.toFixed(2)} pt`,
        penalty: true,
      });
    } else if (bullRR.reward <= 2.0) {
      bull.push({
        label: "Penalty: Limited upside room",
        side: "bull",
        weight: -10,
        detail: `Reward ${bullRR.reward.toFixed(2)} pt`,
        penalty: true,
      });
    }
    if (bullRR.rr < 1.5) {
      bull.push({
        label: "Penalty: Poor bullish risk/reward",
        side: "bull",
        weight: -15,
        detail: `R:R ${bullRR.rr.toFixed(2)}`,
        penalty: true,
      });
    } else if (bullRR.rr <= 2.0) {
      bull.push({
        label: "Penalty: Marginal bullish risk/reward",
        side: "bull",
        weight: -8,
        detail: `R:R ${bullRR.rr.toFixed(2)}`,
        penalty: true,
      });
    }
  }
  if (bearRR) {
    if (bearRR.reward < 1.0) {
      bear.push({
        label: "Penalty: Downside target too close",
        side: "bear",
        weight: -20,
        detail: `Reward only ${bearRR.reward.toFixed(2)} pt`,
        penalty: true,
      });
    } else if (bearRR.reward <= 2.0) {
      bear.push({
        label: "Penalty: Limited downside room",
        side: "bear",
        weight: -10,
        detail: `Reward ${bearRR.reward.toFixed(2)} pt`,
        penalty: true,
      });
    }
    if (bearRR.rr < 1.5) {
      bear.push({
        label: "Penalty: Poor bearish risk/reward",
        side: "bear",
        weight: -15,
        detail: `R:R ${bearRR.rr.toFixed(2)}`,
        penalty: true,
      });
    } else if (bearRR.rr <= 2.0) {
      bear.push({
        label: "Penalty: Marginal bearish risk/reward",
        side: "bear",
        weight: -8,
        detail: `R:R ${bearRR.rr.toFixed(2)}`,
        penalty: true,
      });
    }
  }

  const sumBull = Math.max(0, bull.reduce((a, f) => a + f.weight, 0));
  const sumBear = Math.max(0, bear.reduce((a, f) => a + f.weight, 0));
  const bullScore = Math.max(0, Math.min(100, sumBull));
  const bearScore = Math.max(0, Math.min(100, sumBear));

  let recommendation: ValidationResult["recommendation"] = "Neutral / No Edge";
  const diff = bullScore - bearScore;
  if (diff >= 15 && bullScore >= 40) recommendation = "Calls Favored";
  else if (diff <= -15 && bearScore >= 40) recommendation = "Puts Favored";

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
    // Show the dominant side's RR even when Neutral
    if (bullScore >= bearScore && bullRR) {
      invalidation = bullRR.invalidation;
      target = bullRR.target;
    } else if (bearRR) {
      invalidation = bearRR.invalidation;
      target = bearRR.target;
    }
  }

  // Sort: positives first by weight desc, penalties last
  const sortReasons = (arr: ValidationFactor[]) =>
    arr.sort((a, b) => {
      if (a.penalty !== b.penalty) return a.penalty ? 1 : -1;
      return Math.abs(b.weight) - Math.abs(a.weight);
    });

  return {
    bull: bullScore,
    bear: bearScore,
    recommendation,
    confidence: Math.max(bullScore, bearScore),
    bullReasons: sortReasons(bull),
    bearReasons: sortReasons(bear),
    mostImportantLevel: mostImportant,
    invalidationLevel: invalidation,
    targetLevel: target,
    bullRR,
    bearRR,
    dataOk: true,
  };
}
