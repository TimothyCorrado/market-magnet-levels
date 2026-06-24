// Trade Validation Engine for 5–14 DTE SPY options.
//
// Combines SPX institutional structure (high weight), SPY confirmation +
// ES futures + Net GEX (medium weight), and VIX direction (low weight)
// into bullish / bearish bias scores out of 100.
//
// Every contributing factor is returned so the UI can show the reasoning.

import type { GexStructure } from "@/lib/gex-engine";

export type ValidationFactor = {
  label: string;
  side: "bull" | "bear";
  weight: number; // points contributed (signed by side)
  detail?: string;
};

export type ValidationResult = {
  bull: number; // 0-100
  bear: number; // 0-100
  recommendation: "Calls Favored" | "Puts Favored" | "Neutral / No Edge";
  confidence: number; // 0-100 (max of bull/bear)
  bullReasons: ValidationFactor[];
  bearReasons: ValidationFactor[];
  mostImportantLevel: { label: string; price: number } | null;
  invalidationLevel: number | null;
  targetLevel: number | null;
  dataOk: boolean;
};

type Inputs = {
  spot: number | null;
  spyGex: GexStructure | null;
  spxOnSpy: GexStructure | null; // SPX structure projected to SPY scale
  esChange?: number | null; // ES futures % change
  vixChange?: number | null; // VIX % change
};

// Weight budget (max points contributable per category):
//   High (SPX structural):    60
//   Medium (SPY/ES/Net GEX):  30
//   Low (VIX direction):      10
const W = {
  spxFlip: 14,
  spxGammaWall: 10,
  spxCallWall: 8,
  spxPutWall: 8,
  spxConfluence: 10,
  spxFlipDistance: 10,
  spyFlip: 8,
  spyWalls: 6,
  esFutures: 8,
  netGex: 8,
  vix: 10,
};

export function validateTrade({
  spot,
  spyGex,
  spxOnSpy,
  esChange,
  vixChange,
}: Inputs): ValidationResult {
  const bull: ValidationFactor[] = [];
  const bear: ValidationFactor[] = [];

  const push = (arr: ValidationFactor[], f: ValidationFactor) => arr.push(f);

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
      dataOk: false,
    };
  }

  const s = spot as number;

  // ---------- HIGH WEIGHT: SPX structure ----------
  if (spxOnSpy) {
    const flip = spxOnSpy.gammaFlip;
    if (flip != null) {
      const dist = Math.abs(s - flip);
      if (s > flip) {
        push(bull, {
          label: "Above SPX Gamma Flip",
          side: "bull",
          weight: W.spxFlip,
          detail: `Spot ${s.toFixed(2)} > flip ${flip.toFixed(2)} — dealers long gamma, stabilizing`,
        });
        // Distance to flip — further above = more durable
        const distPts = Math.min(W.spxFlipDistance, Math.round(dist * 2));
        if (distPts > 0)
          push(bull, {
            label: "Comfortable buffer above flip",
            side: "bull",
            weight: distPts,
            detail: `${dist.toFixed(2)} pts above`,
          });
      } else if (s < flip) {
        push(bear, {
          label: "Below SPX Gamma Flip",
          side: "bear",
          weight: W.spxFlip,
          detail: `Spot ${s.toFixed(2)} < flip ${flip.toFixed(2)} — dealers short gamma, amplifies moves down`,
        });
        const distPts = Math.min(W.spxFlipDistance, Math.round(dist * 2));
        if (distPts > 0)
          push(bear, {
            label: "Deep below flip",
            side: "bear",
            weight: distPts,
            detail: `${dist.toFixed(2)} pts below`,
          });
      }
    }

    if (spxOnSpy.gammaWall != null) {
      const gw = spxOnSpy.gammaWall;
      if (gw > s) {
        push(bull, {
          label: "SPX Gamma Wall above price",
          side: "bull",
          weight: W.spxGammaWall,
          detail: `Magnet at ${gw.toFixed(2)} pulling upward`,
        });
      } else if (gw < s) {
        push(bear, {
          label: "SPX Gamma Wall below price",
          side: "bear",
          weight: W.spxGammaWall,
          detail: `Magnet at ${gw.toFixed(2)} pulling downward`,
        });
      }
    }

    if (spxOnSpy.callWall != null && spxOnSpy.callWall > s) {
      const room = spxOnSpy.callWall - s;
      push(bull, {
        label: "Room to SPX Call Wall",
        side: "bull",
        weight: room >= 2 ? W.spxCallWall : Math.round(W.spxCallWall / 2),
        detail: `${room.toFixed(2)} pts of upside before resistance`,
      });
    } else if (spxOnSpy.callWall != null && spxOnSpy.callWall <= s) {
      push(bear, {
        label: "Price at/above SPX Call Wall",
        side: "bear",
        weight: W.spxCallWall,
        detail: `Resistance ${spxOnSpy.callWall.toFixed(2)} broken or pinned`,
      });
    }

    if (spxOnSpy.putWall != null && spxOnSpy.putWall < s) {
      const room = s - spxOnSpy.putWall;
      push(bull, {
        label: "Above SPX Put Wall support",
        side: "bull",
        weight: room >= 2 ? Math.round(W.spxPutWall / 2) : W.spxPutWall,
        detail: `Support at ${spxOnSpy.putWall.toFixed(2)}`,
      });
    } else if (spxOnSpy.putWall != null && spxOnSpy.putWall >= s) {
      push(bear, {
        label: "Price at/below SPX Put Wall",
        side: "bear",
        weight: W.spxPutWall,
        detail: `Support ${spxOnSpy.putWall.toFixed(2)} compromised`,
      });
    }

    // SPX→SPY confluence
    if (spyGex) {
      const pairs: Array<[number | null, number | null, string]> = [
        [spxOnSpy.gammaWall, spyGex.gammaWall, "Gamma Wall"],
        [spxOnSpy.callWall, spyGex.callWall, "Call Wall"],
        [spxOnSpy.putWall, spyGex.putWall, "Put Wall"],
        [spxOnSpy.gammaFlip, spyGex.gammaFlip, "Gamma Flip"],
      ];
      let agreements = 0;
      for (const [a, b] of pairs) {
        if (a != null && b != null && Math.abs(a - b) <= 1.0) agreements++;
      }
      if (agreements >= 2) {
        const side: "bull" | "bear" = s > (spxOnSpy.gammaFlip ?? s) ? "bull" : "bear";
        push(side === "bull" ? bull : bear, {
          label: "SPX↔SPY confluence",
          side,
          weight: Math.min(W.spxConfluence, agreements * 4),
          detail: `${agreements} aligned institutional levels`,
        });
      }
    }
  }

  // ---------- MEDIUM WEIGHT: SPY + ES + Net GEX ----------
  if (spyGex) {
    if (spyGex.gammaFlip != null) {
      if (s > spyGex.gammaFlip)
        push(bull, {
          label: "Above SPY Gamma Flip",
          side: "bull",
          weight: W.spyFlip,
          detail: `Flip ${spyGex.gammaFlip.toFixed(2)}`,
        });
      else if (s < spyGex.gammaFlip)
        push(bear, {
          label: "Below SPY Gamma Flip",
          side: "bear",
          weight: W.spyFlip,
          detail: `Flip ${spyGex.gammaFlip.toFixed(2)}`,
        });
    }
    if (spyGex.callWall != null && spyGex.callWall > s)
      push(bull, {
        label: "SPY Call Wall above",
        side: "bull",
        weight: W.spyWalls / 2,
        detail: `${spyGex.callWall.toFixed(2)}`,
      });
    if (spyGex.putWall != null && spyGex.putWall < s)
      push(bull, {
        label: "SPY Put Wall below (support)",
        side: "bull",
        weight: W.spyWalls / 2,
        detail: `${spyGex.putWall.toFixed(2)}`,
      });

    if (spyGex.totalGEX != null) {
      if (spyGex.totalGEX > 0)
        push(bull, {
          label: "Positive Net GEX",
          side: "bull",
          weight: W.netGex,
          detail: "Vol-suppressive regime",
        });
      else
        push(bear, {
          label: "Negative Net GEX",
          side: "bear",
          weight: W.netGex,
          detail: "Vol-expansive regime",
        });
    }
  }

  if (typeof esChange === "number" && Number.isFinite(esChange)) {
    if (esChange > 0.1)
      push(bull, {
        label: "ES futures green",
        side: "bull",
        weight: W.esFutures,
        detail: `${esChange.toFixed(2)}%`,
      });
    else if (esChange < -0.1)
      push(bear, {
        label: "ES futures red",
        side: "bear",
        weight: W.esFutures,
        detail: `${esChange.toFixed(2)}%`,
      });
  }

  // ---------- LOW WEIGHT: VIX direction ----------
  if (typeof vixChange === "number" && Number.isFinite(vixChange)) {
    if (vixChange < -0.5)
      push(bull, {
        label: "VIX falling",
        side: "bull",
        weight: W.vix,
        detail: `${vixChange.toFixed(2)}%`,
      });
    else if (vixChange > 0.5)
      push(bear, {
        label: "VIX rising",
        side: "bear",
        weight: W.vix,
        detail: `${vixChange.toFixed(2)}%`,
      });
  }

  const sumBull = bull.reduce((a, f) => a + f.weight, 0);
  const sumBear = bear.reduce((a, f) => a + f.weight, 0);
  const maxBudget = Object.values(W).reduce((a, b) => a + b, 0);

  const bullScore = Math.min(100, Math.round((sumBull / maxBudget) * 100));
  const bearScore = Math.min(100, Math.round((sumBear / maxBudget) * 100));

  const diff = bullScore - bearScore;
  let recommendation: ValidationResult["recommendation"] = "Neutral / No Edge";
  if (diff >= 15 && bullScore >= 40) recommendation = "Calls Favored";
  else if (diff <= -15 && bearScore >= 40) recommendation = "Puts Favored";

  // Most important level = strongest SPX structural anchor available
  let mostImportant: ValidationResult["mostImportantLevel"] = null;
  if (spxOnSpy?.gammaWall != null)
    mostImportant = { label: "SPX Gamma Wall (SPY eq)", price: spxOnSpy.gammaWall };
  else if (spxOnSpy?.gammaFlip != null)
    mostImportant = { label: "SPX Gamma Flip (SPY eq)", price: spxOnSpy.gammaFlip };
  else if (spyGex?.gammaWall != null)
    mostImportant = { label: "SPY Gamma Wall", price: spyGex.gammaWall };

  // Invalidation + target depend on recommendation
  let invalidation: number | null = null;
  let target: number | null = null;
  const flip = spxOnSpy?.gammaFlip ?? spyGex?.gammaFlip ?? null;
  const callWall = spxOnSpy?.callWall ?? spyGex?.callWall ?? null;
  const putWall = spxOnSpy?.putWall ?? spyGex?.putWall ?? null;
  const gammaWall = spxOnSpy?.gammaWall ?? spyGex?.gammaWall ?? null;

  if (recommendation === "Calls Favored") {
    invalidation = flip ?? putWall ?? null;
    target = callWall ?? gammaWall ?? null;
  } else if (recommendation === "Puts Favored") {
    invalidation = flip ?? callWall ?? null;
    target = putWall ?? gammaWall ?? null;
  }

  return {
    bull: bullScore,
    bear: bearScore,
    recommendation,
    confidence: Math.max(bullScore, bearScore),
    bullReasons: bull.sort((a, b) => b.weight - a.weight),
    bearReasons: bear.sort((a, b) => b.weight - a.weight),
    mostImportantLevel: mostImportant,
    invalidationLevel: invalidation,
    targetLevel: target,
    dataOk: true,
  };
}
