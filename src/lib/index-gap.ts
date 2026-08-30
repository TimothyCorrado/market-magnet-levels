// Pure math for the Index Gap / Live Index Estimate strip.
// Conversion is ALWAYS ratio-driven; the dollar gap is informational only.

import type { SyncCalibration } from "@/lib/index-gap.functions";

export type CalibAge = "normal" | "older" | "stale";

export function calibAge(iso: string | null | undefined): { ms: number | null; level: CalibAge } {
  if (!iso) return { ms: null, level: "stale" };
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms)) return { ms: null, level: "stale" };
  if (ms < 30 * 60_000) return { ms, level: "normal" };
  if (ms < 60 * 60_000) return { ms, level: "older" };
  return { ms, level: "stale" };
}

export function ageLabel(level: CalibAge): string {
  return level === "normal"
    ? "Normal"
    : level === "older"
      ? "Older calibration"
      : "Estimate may be less accurate";
}

/** Estimated index value from live SPY using the synchronized ratio. */
export function estimateIndex(liveSpy: number | null, cal: SyncCalibration | null): number | null {
  if (liveSpy == null || !cal || !isFinite(cal.ratio)) return null;
  return liveSpy * cal.ratio;
}

export type StrikeConversion = {
  /** Estimated index value now. */
  estIndex: number;
  /** SPY price at which the strike is estimated at-the-money. */
  spyItmLevel: number;
  itm: boolean;
  /** Absolute index-point distance between est index and strike. */
  indexDistance: number;
  /** Signed SPY move still needed to reach ITM (0 when already ITM). */
  spyNeeded: number;
};

export function convertStrike(opts: {
  liveSpy: number;
  cal: SyncCalibration;
  strike: number;
  type: "call" | "put";
}): StrikeConversion | null {
  const { liveSpy, cal, strike, type } = opts;
  if (!isFinite(cal.ratio) || cal.ratio <= 0 || !isFinite(strike)) return null;
  const estIndex = liveSpy * cal.ratio;
  const spyItmLevel = strike / cal.ratio;
  const itm = type === "call" ? estIndex > strike : estIndex < strike;
  return {
    estIndex,
    spyItmLevel,
    itm,
    indexDistance: Math.abs(estIndex - strike),
    spyNeeded: itm ? 0 : spyItmLevel - liveSpy,
  };
}

/** Nearby strikes around the estimated index value. */
export function nearbyStrikes(estIndex: number, step: number, count = 3): number[] {
  const base = Math.round(estIndex / step) * step;
  const out: number[] = [];
  const half = Math.floor(count / 2);
  for (let i = -half; i <= count - half - 1; i++) out.push(+(base + i * step).toFixed(2));
  return out;
}
