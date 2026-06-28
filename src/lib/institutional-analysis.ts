// Separates "Institutional Activity" (OI changes) from "Dealer Impact" (Net GEX
// changes). The dashboard treats OI as the primary signal and Net GEX as
// confirmation/context only — never as a directional bias on its own.

import type { PositioningChange } from "@/lib/positioning-diff";

export type PositioningShape =
  | "Upside Call Build"
  | "Downside Hedge Build"
  | "Balanced / Strangle"
  | "Put Hedge Removal"
  | "Call Exposure Reduced"
  | "Mixed / Neutral";

export type DealerLabel =
  | "Stabilizing"
  | "Volatility-supportive"
  | "Mixed"
  | "—";

export type NetGexTilt = "Positive" | "Negative" | "Mixed" | "—";

export type InstitutionalActivity = {
  callsAdded: PositioningChange | null;   // largest +ΔCallOI
  putsAdded: PositioningChange | null;    // largest +ΔPutOI
  callsRemoved: PositioningChange | null; // largest −ΔCallOI
  putsRemoved: PositioningChange | null;  // largest −ΔPutOI
  shape: PositioningShape;
};

export type DealerImpact = {
  largestPosGex: PositioningChange | null;
  largestNegGex: PositioningChange | null;
  tilt: NetGexTilt;
  label: DealerLabel;
};

const SHAPE_THRESHOLD = 500; // min |ΔOI| to count as "large"

export function analyzeInstitutional(changes: PositioningChange[]): InstitutionalActivity {
  const callsAdded =
    [...changes].filter((c) => c.deltaCallOI > 0).sort((a, b) => b.deltaCallOI - a.deltaCallOI)[0] ?? null;
  const putsAdded =
    [...changes].filter((c) => c.deltaPutOI > 0).sort((a, b) => b.deltaPutOI - a.deltaPutOI)[0] ?? null;
  const callsRemoved =
    [...changes].filter((c) => c.deltaCallOI < 0).sort((a, b) => a.deltaCallOI - b.deltaCallOI)[0] ?? null;
  const putsRemoved =
    [...changes].filter((c) => c.deltaPutOI < 0).sort((a, b) => a.deltaPutOI - b.deltaPutOI)[0] ?? null;

  // Shape — judged ABOVE / BELOW spot using each change's distanceFromSpot.
  const above = (c: PositioningChange) => (c.distanceFromSpot ?? 0) >= 0;
  const sumCallAddAbove = changes
    .filter((c) => c.deltaCallOI > 0 && above(c))
    .reduce((a, c) => a + c.deltaCallOI, 0);
  const sumPutAddBelow = changes
    .filter((c) => c.deltaPutOI > 0 && !above(c))
    .reduce((a, c) => a + c.deltaPutOI, 0);
  const sumCallCutAbove = changes
    .filter((c) => c.deltaCallOI < 0 && above(c))
    .reduce((a, c) => a + Math.abs(c.deltaCallOI), 0);
  const sumPutCutBelow = changes
    .filter((c) => c.deltaPutOI < 0 && !above(c))
    .reduce((a, c) => a + Math.abs(c.deltaPutOI), 0);

  const bigCallBuild = sumCallAddAbove >= SHAPE_THRESHOLD;
  const bigPutBuild = sumPutAddBelow >= SHAPE_THRESHOLD;
  const bigCallCut = sumCallCutAbove >= SHAPE_THRESHOLD;
  const bigPutCut = sumPutCutBelow >= SHAPE_THRESHOLD;

  let shape: PositioningShape = "Mixed / Neutral";
  if (bigCallBuild && bigPutBuild) shape = "Balanced / Strangle";
  else if (bigCallBuild) shape = "Upside Call Build";
  else if (bigPutBuild) shape = "Downside Hedge Build";
  else if (bigPutCut) shape = "Put Hedge Removal";
  else if (bigCallCut) shape = "Call Exposure Reduced";

  return { callsAdded, putsAdded, callsRemoved, putsRemoved, shape };
}

export function analyzeDealer(changes: PositioningChange[]): DealerImpact {
  if (changes.length === 0) {
    return { largestPosGex: null, largestNegGex: null, tilt: "—", label: "—" };
  }
  const largestPosGex =
    [...changes].filter((c) => c.deltaNetGEX > 0).sort((a, b) => b.deltaNetGEX - a.deltaNetGEX)[0] ?? null;
  const largestNegGex =
    [...changes].filter((c) => c.deltaNetGEX < 0).sort((a, b) => a.deltaNetGEX - b.deltaNetGEX)[0] ?? null;

  const totalPos = changes.filter((c) => c.deltaNetGEX > 0).reduce((a, c) => a + c.deltaNetGEX, 0);
  const totalNeg = changes.filter((c) => c.deltaNetGEX < 0).reduce((a, c) => a + Math.abs(c.deltaNetGEX), 0);

  let tilt: NetGexTilt = "Mixed";
  let label: DealerLabel = "Mixed";
  if (totalPos === 0 && totalNeg === 0) {
    tilt = "—";
    label = "—";
  } else if (totalPos > totalNeg * 1.3) {
    tilt = "Positive";
    label = "Stabilizing";
  } else if (totalNeg > totalPos * 1.3) {
    tilt = "Negative";
    label = "Volatility-supportive";
  }

  return { largestPosGex, largestNegGex, tilt, label };
}

/** Compact, human-readable signed number: -360, 1.2K, -3.6M, 1.1B. */
export function fmtCompactSigned(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  const sign = n < 0 ? "-" : n > 0 ? "+" : "";
  const abs = Math.abs(n);
  if (abs < 1000) return `${sign}${Math.round(abs)}`;
  if (abs < 1e6) return `${sign}${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`;
  if (abs < 1e9) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  return `${sign}${(abs / 1e9).toFixed(1)}B`;
}

export function perRowInterpretation(c: PositioningChange): {
  institutional: string;
  dealer: string;
} {
  const above = (c.distanceFromSpot ?? 0) >= 0;
  const ac = Math.abs(c.deltaCallOI);
  const ap = Math.abs(c.deltaPutOI);
  let inst = "Mixed";
  if (ac >= ap * 1.3) {
    if (c.deltaCallOI > 0) inst = above ? "Upside call build" : "Call build below spot";
    else if (c.deltaCallOI < 0) inst = above ? "Call exposure reduced" : "Call cut below spot";
  } else if (ap >= ac * 1.3) {
    if (c.deltaPutOI > 0) inst = above ? "Put build above spot" : "Downside hedge build";
    else if (c.deltaPutOI < 0) inst = above ? "Put cut above spot" : "Put hedge removal";
  } else if (c.deltaCallOI > 0 && c.deltaPutOI > 0) {
    inst = "Strangle build";
  }
  const dealer =
    c.deltaNetGEX > 0
      ? `Positive ΔGEX (${fmtCompactSigned(c.deltaNetGEX)}) · stabilizing`
      : c.deltaNetGEX < 0
        ? `Negative ΔGEX (${fmtCompactSigned(c.deltaNetGEX)}) · vol-supportive`
        : "Neutral ΔGEX";
  return { institutional: inst, dealer };
}
