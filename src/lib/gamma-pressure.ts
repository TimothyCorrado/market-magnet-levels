// Gamma Pressure Map v1
// Computes dealer-pressure style support/resistance scores per strike
// using SPY OI/gamma, walls, SPX confirmation, and Floor/Gravity/Ceiling
// membership. Designed to feed a visual pressure ladder above the
// existing Market Map.

import type { StrikeRow } from "@/lib/options.functions";

export type GammaPressureInputs = {
  price: number;
  strikes: StrikeRow[];
  visibleStrikes?: number[];
  callWall?: number | null;
  putWall?: number | null;
  magnet?: number | null;
  gammaWall?: number | null;
  spxCallWall?: number | null;
  spxPutWall?: number | null;
  spxGammaWall?: number | null;
  spxMagnet?: number | null;
  floor?: { low: number; high: number } | null;
  gravity?: { low: number; high: number; center: number } | null;
  ceiling?: { low: number; high: number } | null;
  // Optional snapshot of previous run for stability/migration
  previous?: GammaPressureResult | null;
};

export type StrikePressure = {
  strike: number;
  support: number;          // 0..10
  resistance: number;       // 0..10
  net: number;              // -10..+10  (support - resistance)
  contributors: string[];   // human readable
  zone: "floor" | "gravity" | "ceiling" | null;
  spxConfirmed: boolean;
  isGammaWall: boolean;
  isMagnet: boolean;
  trend?: "stable" | "rising" | "falling" | "strengthening" | "weakening";
};

export type TradeZone =
  | "CALL WATCH"
  | "PUT WATCH"
  | "NO TRADE"
  | "BREAKOUT WATCH"
  | "REVERSAL WATCH";

export type PressureBias = "Bullish" | "Bearish" | "Neutral";

export type EarlyWarning = "None" | "Bullish Drift" | "Bearish Drift";

export type GammaPressureResult = {
  price: number;
  rows: StrikePressure[];           // sorted ascending by strike
  strongestSupport: StrikePressure | null;
  strongestResistance: StrikePressure | null;
  topSupports: StrikePressure[];    // top 3
  topResistances: StrikePressure[]; // top 3
  pressureBias: PressureBias;
  biasConfidence: number;           // 0..100
  tradeZone: TradeZone;
  tradeZoneReason: string;
  earlyWarning: EarlyWarning;
  earlyWarningReason: string;
  stability: {
    gravityCenter: "rising" | "falling" | "stable" | "unknown";
    supportDrift: "rising" | "falling" | "stable" | "unknown";
    resistanceDrift: "rising" | "falling" | "stable" | "unknown";
  };
  // Diagnostics for AI Review
  diag: {
    top5Support: { strike: number; score: number; contributors: string[] }[];
    top5Resistance: { strike: number; score: number; contributors: string[] }[];
  };
};

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

function near(a: number, b: number | null | undefined, tol: number) {
  if (b == null || !isFinite(b)) return false;
  return Math.abs(a - b) <= tol;
}

function inRange(s: number, r?: { low: number; high: number } | null) {
  if (!r) return false;
  return s >= r.low && s <= r.high;
}

export function buildGammaPressureMap(inp: GammaPressureInputs): GammaPressureResult {
  const { price, strikes, previous } = inp;
  if (!strikes.length) {
    return emptyResult(price);
  }

  // Restrict to visible window if provided; else nearest 25 strikes around price.
  let pool = strikes.slice().sort((a, b) => a.strike - b.strike);
  if (inp.visibleStrikes?.length) {
    const set = new Set(inp.visibleStrikes);
    pool = pool.filter((s) => set.has(s.strike));
  } else {
    pool = pool
      .slice()
      .sort((a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price))
      .slice(0, 25)
      .sort((a, b) => a.strike - b.strike);
  }

  const maxCallOI = Math.max(1, ...pool.map((s) => s.callOI));
  const maxPutOI = Math.max(1, ...pool.map((s) => s.putOI));
  const maxGamma = Math.max(1e-9, ...pool.map((s) => s.combinedGammaScore));
  // tolerance for SPX-vs-SPY confirmation in strike points
  const tol = Math.max(0.5, price * 0.002);

  const rows: StrikePressure[] = pool.map((s) => {
    let support = 0;
    let resistance = 0;
    const contributors: string[] = [];

    const distAbs = Math.abs(s.strike - price);
    const proximity = clamp(1 - distAbs / Math.max(1, price * 0.02), 0, 1); // 0..1
    const below = s.strike <= price;
    const above = s.strike >= price;

    // --- OI weight ---
    const putOIn = s.putOI / maxPutOI;
    const callOIn = s.callOI / maxCallOI;
    if (below && putOIn > 0.15) {
      support += 3.5 * putOIn;
      if (putOIn > 0.5) contributors.push(`Put OI ${Math.round(putOIn * 100)}%`);
    }
    if (above && callOIn > 0.15) {
      resistance += 3.5 * callOIn;
      if (callOIn > 0.5) contributors.push(`Call OI ${Math.round(callOIn * 100)}%`);
    }

    // --- Gamma concentration ---
    const gammaN = s.combinedGammaScore / maxGamma;
    if (gammaN > 0.25) {
      if (below) support += 2.0 * gammaN;
      else resistance += 2.0 * gammaN;
      if (gammaN > 0.6) contributors.push(`Gamma ${Math.round(gammaN * 100)}%`);
    }

    // --- Walls (SPY-side) ---
    let isGammaWall = false;
    let isMagnet = false;
    if (near(s.strike, inp.putWall, tol)) {
      support += 2.2;
      contributors.push("Put Wall");
    }
    if (near(s.strike, inp.callWall, tol)) {
      resistance += 2.2;
      contributors.push("Call Wall");
    }
    if (near(s.strike, inp.gammaWall, tol)) {
      isGammaWall = true;
      if (below) support += 1.8;
      else resistance += 1.8;
      contributors.push("Gamma Wall");
    }
    if (near(s.strike, inp.magnet, tol)) {
      isMagnet = true;
      contributors.push("Magnet");
    }

    // --- SPX confirmation ---
    let spxConfirmed = false;
    if (near(s.strike, inp.spxPutWall, tol)) {
      support += 1.5;
      spxConfirmed = true;
      contributors.push("SPX Put Wall");
    }
    if (near(s.strike, inp.spxCallWall, tol)) {
      resistance += 1.5;
      spxConfirmed = true;
      contributors.push("SPX Call Wall");
    }
    if (near(s.strike, inp.spxGammaWall, tol)) {
      if (below) support += 1.2;
      else resistance += 1.2;
      spxConfirmed = true;
      contributors.push("SPX Gamma Wall");
    }
    if (near(s.strike, inp.spxMagnet, tol)) {
      spxConfirmed = true;
      contributors.push("SPX Magnet");
    }

    // --- Floor / Gravity / Ceiling membership ---
    let zone: StrikePressure["zone"] = null;
    if (inRange(s.strike, inp.floor)) {
      zone = "floor";
      support += 1.6;
      contributors.push("Floor");
    } else if (inRange(s.strike, inp.ceiling)) {
      zone = "ceiling";
      resistance += 1.6;
      contributors.push("Ceiling");
    } else if (inRange(s.strike, inp.gravity)) {
      zone = "gravity";
      contributors.push("Gravity");
    }

    // Small proximity nudge so the bars peak near price
    support += proximity * 0.6;
    resistance += proximity * 0.6;

    support = clamp(support, 0, 10);
    resistance = clamp(resistance, 0, 10);

    return {
      strike: s.strike,
      support: +support.toFixed(2),
      resistance: +resistance.toFixed(2),
      net: +(support - resistance).toFixed(2),
      contributors,
      zone,
      spxConfirmed,
      isGammaWall,
      isMagnet,
    };
  });

  // Normalize so the strongest bar peaks near 10 (helps the visual read).
  const maxSup = Math.max(0.001, ...rows.map((r) => r.support));
  const maxRes = Math.max(0.001, ...rows.map((r) => r.resistance));
  if (maxSup < 9) {
    const k = 9.5 / maxSup;
    rows.forEach((r) => (r.support = +clamp(r.support * k, 0, 10).toFixed(2)));
  }
  if (maxRes < 9) {
    const k = 9.5 / maxRes;
    rows.forEach((r) => (r.resistance = +clamp(r.resistance * k, 0, 10).toFixed(2)));
  }
  rows.forEach((r) => (r.net = +(r.support - r.resistance).toFixed(2)));

  // --- Top supports / resistances ---
  const supportsRanked = rows
    .filter((r) => r.strike <= price)
    .slice()
    .sort((a, b) => b.support - a.support);
  const resistancesRanked = rows
    .filter((r) => r.strike >= price)
    .slice()
    .sort((a, b) => b.resistance - a.resistance);

  const strongestSupport = supportsRanked[0] ?? null;
  const strongestResistance = resistancesRanked[0] ?? null;
  const topSupports = supportsRanked.slice(0, 3);
  const topResistances = resistancesRanked.slice(0, 3);

  // --- Pressure bias ---
  const supSum = supportsRanked.slice(0, 5).reduce((a, r) => a + r.support, 0);
  const resSum = resistancesRanked.slice(0, 5).reduce((a, r) => a + r.resistance, 0);
  const diff = supSum - resSum;
  let pressureBias: PressureBias = "Neutral";
  if (diff > 3) pressureBias = "Bullish";
  else if (diff < -3) pressureBias = "Bearish";
  const biasConfidence = clamp(Math.round((Math.abs(diff) / Math.max(1, supSum + resSum)) * 200), 0, 100);

  // --- Trade zone ---
  let tradeZone: TradeZone = "NO TRADE";
  let tradeZoneReason = "Price is balanced inside gravity / between major edges.";
  if (inp.ceiling && price > inp.ceiling.high) {
    tradeZone = "BREAKOUT WATCH";
    tradeZoneReason = `Price above ceiling ${inp.ceiling.low}-${inp.ceiling.high} — breakout watch.`;
  } else if (inp.floor && price < inp.floor.low) {
    tradeZone = "BREAKOUT WATCH";
    tradeZoneReason = `Price below floor ${inp.floor.low}-${inp.floor.high} — breakdown watch.`;
  } else if (strongestSupport && Math.abs(price - strongestSupport.strike) <= 1) {
    tradeZone = "CALL WATCH";
    tradeZoneReason = `Price within 1pt of strongest support ${strongestSupport.strike}.`;
  } else if (strongestResistance && Math.abs(strongestResistance.strike - price) <= 1) {
    tradeZone = "PUT WATCH";
    tradeZoneReason = `Price within 1pt of strongest resistance ${strongestResistance.strike}.`;
  } else if (inp.gravity && inRange(price, { low: inp.gravity.low, high: inp.gravity.high })) {
    tradeZone = "NO TRADE";
    tradeZoneReason = `Price inside gravity ${inp.gravity.low}-${inp.gravity.high}.`;
  }

  // --- Stability / migration (vs previous snapshot) ---
  const stability = {
    gravityCenter: "unknown" as "rising" | "falling" | "stable" | "unknown",
    supportDrift: "unknown" as "rising" | "falling" | "stable" | "unknown",
    resistanceDrift: "unknown" as "rising" | "falling" | "stable" | "unknown",
  };
  let earlyWarning: EarlyWarning = "None";
  let earlyWarningReason = "No structural drift detected.";

  if (previous) {
    const dGrav =
      inp.gravity && previous.rows.length
        ? inp.gravity.center -
          (previous.rows.find((r) => r.zone === "gravity")?.strike ?? inp.gravity.center)
        : 0;
    stability.gravityCenter = labelDrift(dGrav);
    const prevTopSup = previous.strongestSupport?.strike;
    const prevTopRes = previous.strongestResistance?.strike;
    const dSup = strongestSupport && prevTopSup != null ? strongestSupport.strike - prevTopSup : 0;
    const dRes = strongestResistance && prevTopRes != null ? strongestResistance.strike - prevTopRes : 0;
    stability.supportDrift = labelDrift(dSup);
    stability.resistanceDrift = labelDrift(dRes);

    // Per-row trend tagging
    rows.forEach((r) => {
      const prev = previous.rows.find((p) => p.strike === r.strike);
      if (!prev) return;
      const dSupRow = r.support - prev.support;
      const dResRow = r.resistance - prev.resistance;
      if (Math.abs(dSupRow) < 0.5 && Math.abs(dResRow) < 0.5) r.trend = "stable";
      else if (dSupRow > 0.5) r.trend = "strengthening";
      else if (dSupRow < -0.5) r.trend = "weakening";
      else if (dResRow > 0.5) r.trend = "strengthening";
      else if (dResRow < -0.5) r.trend = "weakening";
    });

    // Early warning
    if (dRes < -0.5 && stability.gravityCenter === "falling") {
      earlyWarning = "Bearish Drift";
      earlyWarningReason = "Resistance moving lower while gravity drifts down.";
    } else if (dSup > 0.5 && stability.gravityCenter === "rising") {
      earlyWarning = "Bullish Drift";
      earlyWarningReason = "Support moving higher while gravity drifts up.";
    }
  }

  // Reversal-watch override: price retraced from a high-pressure zone within 2 points
  if (
    previous &&
    strongestResistance &&
    Math.abs(previous.price - strongestResistance.strike) < 1.5 &&
    price < previous.price - 0.5
  ) {
    tradeZone = "REVERSAL WATCH";
    tradeZoneReason = `Rejected at ${strongestResistance.strike}, now pulling back.`;
  } else if (
    previous &&
    strongestSupport &&
    Math.abs(previous.price - strongestSupport.strike) < 1.5 &&
    price > previous.price + 0.5
  ) {
    tradeZone = "REVERSAL WATCH";
    tradeZoneReason = `Bounced from ${strongestSupport.strike}, now lifting.`;
  }

  return {
    price,
    rows,
    strongestSupport,
    strongestResistance,
    topSupports,
    topResistances,
    pressureBias,
    biasConfidence,
    tradeZone,
    tradeZoneReason,
    earlyWarning,
    earlyWarningReason,
    stability,
    diag: {
      top5Support: supportsRanked.slice(0, 5).map((r) => ({
        strike: r.strike,
        score: r.support,
        contributors: r.contributors,
      })),
      top5Resistance: resistancesRanked.slice(0, 5).map((r) => ({
        strike: r.strike,
        score: r.resistance,
        contributors: r.contributors,
      })),
    },
  };
}

function labelDrift(d: number): "rising" | "falling" | "stable" {
  if (Math.abs(d) < 0.25) return "stable";
  return d > 0 ? "rising" : "falling";
}

function emptyResult(price: number): GammaPressureResult {
  return {
    price,
    rows: [],
    strongestSupport: null,
    strongestResistance: null,
    topSupports: [],
    topResistances: [],
    pressureBias: "Neutral",
    biasConfidence: 0,
    tradeZone: "NO TRADE",
    tradeZoneReason: "No data.",
    earlyWarning: "None",
    earlyWarningReason: "",
    stability: { gravityCenter: "unknown", supportDrift: "unknown", resistanceDrift: "unknown" },
    diag: { top5Support: [], top5Resistance: [] },
  };
}
