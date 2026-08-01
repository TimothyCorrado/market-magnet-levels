// Pure volatility-environment logic for the 📊 Market Stability (VIX) card.
//
// IMPORTANT: nothing here states or implies market direction. VIX measures
// expected volatility. Outputs describe stability, expected movement,
// vulnerability to surprises, and whether VIX confirms an ongoing move.

import type { CatalystRisk } from "@/lib/market-catalysts";
import type { BiasClassification } from "@/lib/market-bias";

export type VixEnvironment =
  | "Very Stable"
  | "Stable"
  | "Normal"
  | "Elevated Volatility"
  | "High Volatility"
  | "Extreme Volatility";

export const ENV_META: Record<VixEnvironment, { icon: string; cls: string }> = {
  "Very Stable": { icon: "🟢", cls: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10" },
  Stable: { icon: "🟢", cls: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10" },
  Normal: { icon: "🟡", cls: "text-amber-500 border-amber-500/30 bg-amber-500/10" },
  "Elevated Volatility": { icon: "🟠", cls: "text-orange-500 border-orange-500/30 bg-orange-500/10" },
  "High Volatility": { icon: "🔴", cls: "text-rose-500 border-rose-500/30 bg-rose-500/10" },
  "Extreme Volatility": { icon: "🚨", cls: "text-rose-500 border-rose-500/40 bg-rose-500/15" },
};

export function classifyEnvironment(vix: number): VixEnvironment {
  if (vix < 12) return "Very Stable";
  if (vix < 16) return "Stable";
  if (vix < 20) return "Normal";
  if (vix < 25) return "Elevated Volatility";
  if (vix <= 30) return "High Volatility";
  return "Extreme Volatility";
}

/** 100 = extremely calm, 0 = panic. */
export function stabilityScore(input: {
  vix: number;
  changePct: number;
  avg5: number | null;
  avg20: number | null;
}): number {
  const { vix, changePct, avg5, avg20 } = input;

  // Level component (0-70): calm below ~12, panic near ~40.
  const lvl = Math.max(0, Math.min(1, (vix - 11) / 29));
  let score = 70 * (1 - lvl) + 30;

  // Rate-of-change component: rapidly rising vol reduces stability hardest.
  if (changePct > 0) score -= Math.min(30, changePct * 1.2);
  else score -= Math.max(-8, changePct * 0.25); // falling vol adds a little back

  // Position vs recent averages.
  const rel = (avg: number | null, weight: number) => {
    if (!avg) return;
    const pct = ((vix - avg) / avg) * 100;
    score -= Math.max(-6, Math.min(10, pct * 0.12 * weight));
  };
  rel(avg5, 1);
  rel(avg20, 0.8);

  return Math.round(Math.max(0, Math.min(100, score)));
}

export type ScalpCondition =
  | "Favorable"
  | "Moderate"
  | "Fast Market"
  | "High Risk"
  | "Extreme Volatility";

export const SCALP_META: Record<ScalpCondition, { icon: string; cls: string }> = {
  Favorable: { icon: "✅", cls: "text-emerald-500" },
  Moderate: { icon: "🟡", cls: "text-amber-500" },
  "Fast Market": { icon: "🟠", cls: "text-orange-500" },
  "High Risk": { icon: "🔴", cls: "text-rose-500" },
  "Extreme Volatility": { icon: "🚨", cls: "text-rose-500" },
};

/** Minutes since 8:30 AM CT open; negative before the open. */
export function ctMinutesSinceOpen(now: Date): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const h = Number(p.find((x) => x.type === "hour")?.value ?? "0");
  const m = Number(p.find((x) => x.type === "minute")?.value ?? "0");
  return h * 60 + m - (8 * 60 + 30);
}

export function classifyScalping(input: {
  vix: number;
  changePct: number;
  env: VixEnvironment;
  catalystRisk: CatalystRisk;
  minutesSinceOpen: number;
}): { level: ScalpCondition; note: string } {
  const { vix, changePct, env, catalystRisk, minutesSinceOpen } = input;
  const order: ScalpCondition[] = [
    "Favorable",
    "Moderate",
    "Fast Market",
    "High Risk",
    "Extreme Volatility",
  ];
  let idx = 0;
  if (env === "Normal") idx = 1;
  if (env === "Elevated Volatility") idx = 2;
  if (env === "High Volatility") idx = 3;
  if (env === "Extreme Volatility") idx = 4;

  const notes: string[] = [];
  if (changePct >= 10) {
    idx += 1;
    notes.push("VIX up sharply today");
  } else if (changePct >= 5) {
    notes.push("VIX drifting higher");
  }
  if (catalystRisk === "Very High" || catalystRisk === "Extreme") {
    idx += 1;
    notes.push("major catalyst nearby");
  } else if (catalystRisk === "High") {
    notes.push("catalyst on deck");
  }
  if (minutesSinceOpen >= 0 && minutesSinceOpen < 20) {
    idx += 1;
    notes.push("opening rotation");
  } else if (minutesSinceOpen >= 60 && minutesSinceOpen <= 180) {
    notes.push("mid-morning liquidity");
  } else if (minutesSinceOpen < 0) {
    notes.push("premarket — thinner liquidity");
  } else if (minutesSinceOpen > 390) {
    notes.push("after the cash close");
  }
  if (vix < 13 && Math.abs(changePct) < 3) notes.push("compressed ranges possible");

  return {
    level: order[Math.max(0, Math.min(order.length - 1, idx))]!,
    note: notes.slice(0, 2).join(" · "),
  };
}

export type ExpectedMovement =
  | "Range Bound"
  | "Normal Movement"
  | "Increased Swings"
  | "High Momentum"
  | "Extreme Volatility";

export function expectedMovement(env: VixEnvironment, changePct: number): ExpectedMovement {
  if (env === "Extreme Volatility") return "Extreme Volatility";
  if (env === "High Volatility") return "High Momentum";
  if (env === "Elevated Volatility") return "Increased Swings";
  if (env === "Normal") return changePct >= 8 ? "Increased Swings" : "Normal Movement";
  return changePct >= 12 ? "Normal Movement" : "Range Bound";
}

export type SurpriseRisk = "Low" | "Moderate" | "Elevated" | "High";

export const SURPRISE_META: Record<SurpriseRisk, { icon: string; cls: string }> = {
  Low: { icon: "🟢", cls: "text-emerald-500" },
  Moderate: { icon: "🟡", cls: "text-amber-500" },
  Elevated: { icon: "🟠", cls: "text-orange-500" },
  High: { icon: "🔴", cls: "text-rose-500" },
};

/**
 * Vulnerability to unexpected news. Low implied volatility means comparatively
 * little movement is priced into options, so an unexpected catalyst can produce
 * a larger-than-expected reaction. This is NOT a directional call.
 */
export function computeSurpriseRisk(input: {
  vix: number;
  catalystRisk: CatalystRisk;
}): { level: SurpriseRisk; reason: string } {
  const scale: SurpriseRisk[] = ["Low", "Moderate", "Elevated", "High"];
  let idx: number;
  if (input.vix < 13) idx = 3;
  else if (input.vix < 16) idx = 2;
  else if (input.vix < 20) idx = 1;
  else if (input.vix < 25) idx = 1;
  else idx = 0;

  if (input.catalystRisk === "Very High" || input.catalystRisk === "Extreme") idx += 1;
  else if (input.catalystRisk === "High" && idx < 3) idx += 1;

  const level = scale[Math.max(0, Math.min(3, idx))]!;
  const reason =
    input.vix < 16
      ? "Little movement is priced into options, so unexpected news can produce an outsized reaction. A decline is not implied."
      : input.vix >= 20
        ? "More expected volatility is already priced into options, so surprises are comparatively better absorbed."
        : "Option pricing reflects a broadly average amount of expected movement.";
  return { level, reason };
}

export type SpyVixConfirmation = {
  label: string;
  icon: string;
  cls: string;
  spyDir: "up" | "down" | "flat";
  vixDir: "up" | "down" | "flat";
};

export function spyVixConfirmation(
  spyPct: number | null,
  vixPct: number,
): SpyVixConfirmation | null {
  if (spyPct == null) return null;
  const dir = (v: number, eps: number): "up" | "down" | "flat" =>
    v > eps ? "up" : v < -eps ? "down" : "flat";
  const s = dir(spyPct, 0.05);
  const v = dir(vixPct, 0.5);
  if (s === "flat" || v === "flat")
    return {
      label: "No Clear Confirmation",
      icon: "⚪",
      cls: "text-muted-foreground border-border bg-secondary",
      spyDir: s,
      vixDir: v,
    };
  if (s === "up" && v === "down")
    return {
      label: "Strong Bullish Confirmation",
      icon: "🟢",
      cls: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10",
      spyDir: s,
      vixDir: v,
    };
  if (s === "down" && v === "up")
    return {
      label: "Strong Bearish Confirmation",
      icon: "🔴",
      cls: "text-rose-500 border-rose-500/30 bg-rose-500/10",
      spyDir: s,
      vixDir: v,
    };
  if (s === "up" && v === "up")
    return {
      label: "Bullish Move with Elevated Volatility",
      icon: "🟡",
      cls: "text-amber-500 border-amber-500/30 bg-amber-500/10",
      spyDir: s,
      vixDir: v,
    };
  return {
    label: "Selling Without Rising Fear",
    icon: "🟡",
    cls: "text-amber-500 border-amber-500/30 bg-amber-500/10",
    spyDir: s,
    vixDir: v,
  };
}

export type PositioningConfirmation = {
  strength: "Strong" | "Neutral" | "Weakening";
  detail: string;
  cls: string;
};

/** VIX only confirms or weakens the positioning bias — it never overrides it. */
export function positioningConfirmation(
  bias: BiasClassification | null,
  vixPct: number,
): PositioningConfirmation | null {
  if (!bias) return null;
  const rising = vixPct >= 5;
  const falling = vixPct <= -3;
  const bullish = bias === "Bullish" || bias === "Slightly Bullish";
  const bearish = bias === "Bearish" || bias === "Slightly Bearish";

  if (bullish && rising)
    return {
      strength: "Weakening",
      detail: "Bullish positioning with rapidly rising volatility expectations.",
      cls: "text-amber-500 border-amber-500/30 bg-amber-500/10",
    };
  if (bullish && (falling || Math.abs(vixPct) < 5))
    return {
      strength: "Strong",
      detail: "Bullish positioning with stable or falling volatility expectations.",
      cls: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10",
    };
  if (bearish && rising)
    return {
      strength: "Strong",
      detail: "Bearish positioning with rising volatility expectations.",
      cls: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10",
    };
  if (bearish && falling)
    return {
      strength: "Weakening",
      detail: "Bearish positioning while volatility expectations decline.",
      cls: "text-amber-500 border-amber-500/30 bg-amber-500/10",
    };
  return {
    strength: "Neutral",
    detail: "Volatility expectations neither confirm nor weaken current positioning.",
    cls: "text-muted-foreground border-border bg-secondary",
  };
}

export function stabilitySummary(input: {
  env: VixEnvironment;
  changePct: number;
  surprise: SurpriseRisk;
  score: number;
}): string {
  const { env, changePct, surprise, score } = input;
  if (changePct >= 12)
    return "Volatility expectations are rising quickly. Larger price swings are becoming more likely, and intraday ranges may widen.";
  if (env === "Extreme Volatility" || env === "High Volatility")
    return "Markets are pricing meaningfully increased uncertainty. Larger intraday swings are common, but elevated VIX does not determine direction.";
  if (env === "Elevated Volatility")
    return "Volatility expectations are above normal. Expect wider swings and give positions more room than in calmer sessions.";
  if (env === "Normal")
    return `Volatility remains near normal levels (stability ${score}/100) and current conditions generally support technical trading.`;
  if (surprise === "High" || surprise === "Elevated")
    return "Market expectations remain calm and conditions favor technical trading, but complacency has increased — unexpected news may create outsized reactions.";
  return `Volatility expectations are low (stability ${score}/100) and conditions are broadly orderly for technical trading.`;
}
