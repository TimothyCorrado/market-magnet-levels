/**
 * Similarity Engine v1 — pure helpers for matching setup fingerprints
 * beyond exact-string equality.
 *
 * A fingerprint has shape:  Grade_Bias_Regime_PositionVsGamma_SpxConfirm
 * (see src/lib/setup-fingerprint.ts)
 *
 * Match tiers:
 *   - Exact: all 5 segments equal.
 *   - Near : same bias + same regime, grade ±1, position match.
 *   - Broad: same bias OR same regime.
 */

export type MatchTier = "Exact" | "Near" | "Broad" | "None";

const GRADE_ORDER: Record<string, number> = { A: 4, B: 3, C: 2, D: 1 };

export function parseFingerprint(fp: string) {
  const [grade, bias, regime, position, spx] = (fp || "").split("_");
  return { grade, bias, regime, position, spx };
}

export function similarityTier(a: string, b: string): MatchTier {
  if (!a || !b) return "None";
  if (a === b) return "Exact";
  const pa = parseFingerprint(a);
  const pb = parseFingerprint(b);

  const sameBias = pa.bias === pb.bias;
  const sameRegime = pa.regime === pb.regime;
  const samePos = pa.position === pb.position;
  const gradeDelta = Math.abs(
    (GRADE_ORDER[pa.grade] ?? 0) - (GRADE_ORDER[pb.grade] ?? 0),
  );

  if (sameBias && sameRegime && samePos && gradeDelta <= 1) return "Near";
  if (sameBias || sameRegime) return "Broad";
  return "None";
}

/** Numeric similarity for wall-agreement scores (0..10). Useful for matching
 *  6.4 / 6.7 / 7.1 / 7.3 against a target like 6.8. */
export function wallAgreementSimilar(a: number, b: number, tolerance = 0.5): boolean {
  if (!isFinite(a) || !isFinite(b)) return false;
  return Math.abs(a - b) <= tolerance;
}
