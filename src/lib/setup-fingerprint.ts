/**
 * Setup Fingerprint — deterministic, compact label that identifies the
 * structural "shape" of a trading setup. Used by Historical Setup Analytics
 * to match the current setup against past outcomes.
 *
 * Format: <Grade>_<Bias>_<Regime>_<PositionVsGamma>_<SpxConfirm>
 * Example: A_Bullish_Trend_AboveGamma_StrongSPX
 *
 * Keep this function pure and side-effect free so it can run both at outcome
 * write time (server-side via the dashboard) and at TCC compute time.
 */

export type FingerprintInputs = {
  grade: "A" | "B" | "C" | "D" | null;
  bias: "Bullish" | "Bearish" | "Neutral";
  regime: string | null;            // raw GammaRegimeResult.type
  positionVsGamma: "Above" | "Below" | "At" | null;
  spxConfirmStrength: "None" | "Moderate" | "Strong" | null;
};

/**
 * Maps both live gamma-regime labels (GAMMA PINNING, GAMMA BREAKOUT UP, …,
 * UNDETERMINED) and historical-backfill regimes (Gamma Pinning, Trend Up, …)
 * onto a single shared vocabulary. Without this, live setups whose regime is
 * "UNDETERMINED" or "GAMMA PINNING" never match historical samples even when
 * 200+ backfilled outcomes exist.
 */
const REGIME_MAP: Record<string, string> = {
  // Backfill labels (after replace /\s+/g, "")
  GammaPinning: "GammaPinning",
  TrendUp: "TrendUp",
  TrendDown: "TrendDown",
  Breakout: "TrendUp",
  Range: "Range",
  Mixed: "Mixed",
  // Live gamma-regime labels (raw GammaRegimeType — uppercased w/ spaces)
  "GAMMA PINNING": "GammaPinning",
  "GAMMA BREAKOUT UP": "TrendUp",
  "GAMMA BREAKOUT DOWN": "TrendDown",
  "GAMMA SUPPORT": "Mixed",
  "GAMMA RESISTANCE": "Mixed",
  UNDETERMINED: "Mixed",
  Undetermined: "Mixed",
  // Generic legacy labels
  Trending: "TrendUp",
  Trend: "TrendUp",
  Ranging: "Range",
  Reversal: "Mixed",
  News: "Mixed",
  Quiet: "Range",
  Volatile: "TrendUp",
};

function normaliseRegime(r: string | null | undefined): string {
  if (!r) return "Mixed";
  if (REGIME_MAP[r]) return REGIME_MAP[r];
  const stripped = r.replace(/[^a-zA-Z]/g, "");
  if (REGIME_MAP[stripped]) return REGIME_MAP[stripped];
  return stripped || "Mixed";
}

export function buildSetupFingerprint(input: FingerprintInputs): string {
  const grade = input.grade ?? "D";
  const bias = input.bias;
  const regime = normaliseRegime(input.regime);
  const pos =
    input.positionVsGamma === "Above"
      ? "AboveGamma"
      : input.positionVsGamma === "Below"
        ? "BelowGamma"
        : input.positionVsGamma === "At"
          ? "AtGamma"
          : "NoGamma";
  const spx =
    input.spxConfirmStrength === "Strong"
      ? "StrongSPX"
      : input.spxConfirmStrength === "Moderate"
        ? "ModSPX"
        : "NoSPX";
  return `${grade}_${bias}_${regime}_${pos}_${spx}`;
}

export function describeFingerprint(fp: string): string {
  const [grade, bias, regime, pos, spx] = fp.split("_");
  if (!grade) return fp;
  const posLabel =
    pos === "AboveGamma" ? "Above Gamma" :
    pos === "BelowGamma" ? "Below Gamma" :
    pos === "AtGamma" ? "At Gamma" : "Gamma N/A";
  const spxLabel =
    spx === "StrongSPX" ? "Strong SPX" :
    spx === "ModSPX" ? "Moderate SPX" : "No SPX";
  return `Grade ${grade ?? "?"} · ${bias ?? "?"} · ${regime ?? "?"} · ${posLabel} · ${spxLabel}`;
}

/**
 * Classifies spot vs a wall as Above/Below/At. "At" = within ±0.1%.
 */
export function positionVs(
  spot: number | null | undefined,
  level: number | null | undefined,
): "Above" | "Below" | "At" | null {
  if (typeof spot !== "number" || typeof level !== "number") return null;
  if (!isFinite(spot) || !isFinite(level) || level === 0) return null;
  const pct = ((spot - level) / level) * 100;
  if (Math.abs(pct) < 0.1) return "At";
  return pct > 0 ? "Above" : "Below";
}
