/**
 * Institutional Strike Map v3.6
 *
 * Combines SPY OI, SPX-converted levels, gamma, magnet, ES futures, and the
 * Wall Agreement Engine into a single per-strike Support / Resistance / Pull
 * scoring grid. Consumed by the dashboard StrikeMap component, the Market Map,
 * and the AI Review diagnostics — never recomputed in multiple places.
 */

import type { StrikeRow } from "@/lib/options.functions";
import type { WallAgreementResult } from "@/lib/wall-agreement";
import {
  computeDirectionalPull,
  type DirectionalPull,
} from "@/lib/directional-pull";

export type LabelKind =
  | "SPY Put Wall"
  | "SPY Call Wall"
  | "SPY Gamma Wall"
  | "SPY Magnet"
  | "SPX Put Wall"
  | "SPX Call Wall"
  | "SPX Gamma Wall"
  | "SPX Magnet"
  | "ES Futures"
  | "Wall Cluster"
  | "Historical Hit"
  | "Price";

export type Contributor = {
  label: LabelKind | string;
  /** Weight as a 0..1 fraction of the strike's total score contribution. */
  weight: number;
  /** Optional originating level (e.g. spy-equivalent strike). */
  level?: number;
  side: "support" | "resistance" | "magnet";
};

export type StrikeBin = {
  strike: number;
  distancePct: number; // signed, % from spot
  supportScore: number; // 0..10
  resistanceScore: number; // 0..10
  pullScore: number; // 0..10 absolute pull pressure
  totalScore: number; // 0..10
  contributors: Contributor[];
  /** Per-source weight breakdown (already normalised to fractions). */
  weights: {
    spy: number;
    spx: number;
    gamma: number;
    magnet: number;
    futures: number;
    wallAgreement: number;
    historical: number;
  };
  clusterType: "Support" | "Resistance" | "Magnet" | "Neutral";
};

export type StrikeCluster = {
  strike: number;
  type: "Support" | "Resistance" | "Magnet";
  strength: number; // 0..10
  contributorCount: number;
  contributors: Contributor[];
};

export type MissingLabelAudit = {
  label: LabelKind;
  expectedLevel: number | null;
  rendered: boolean;
};

/** A contiguous price zone derived from adjacent strikes sharing strong score. */
export type Zone = {
  low: number;
  high: number;
  center: number;
  strikes: number[];
  /** Peak component score across the zone (0..10). */
  strength: number;
  contributors: Contributor[];
};

export type GravityState =
  | "Pulling Into Gravity"
  | "Pinning Inside Gravity"
  | "Rejecting From Gravity"
  | "Escaping Up"
  | "Escaping Down"
  | "No Gravity";

export type BreakoutOdds = {
  stay: number; // 0..100
  up: number;
  down: number;
  factors: string[];
};

export type MarketStructure = {
  floor: Zone | null;
  gravityZone: Zone | null;
  gravityCenter: number | null;
  ceiling: Zone | null;
  oiMagnet: number | null;
  oiMagnetAgreesWithGravity: boolean;
  oiMagnetVsGravityPct: number | null;
  likelyPath: string | null;
  state: GravityState;
  stateIcon: string;
  stateTone: "bull" | "bear" | "magnet" | "neutral";
  breakoutOdds: BreakoutOdds;
  /** Canonical source of truth — every panel must read these. */
  primarySupport: number | null;
  primaryResistance: number | null;
};

// ── Price-history cache for state detection (module-scoped, per ticker) ─────
type HistEntry = { t: number; price: number; insideGravity: boolean };
const PRICE_HISTORY = new Map<string, HistEntry[]>();
const HISTORY_MS = 5 * 60_000;
const HISTORY_MAX = 200;

export type StrikeMapResult = {
  bins: StrikeBin[];
  topSupport: StrikeCluster[];
  topResistance: StrikeCluster[];
  magnetCluster: StrikeCluster | null;
  primarySupport: number | null;
  primaryResistance: number | null;
  magnet: number | null;
  gammaWall: number | null;
  pull: DirectionalPull;
  /** v3.7 — unified market structure (Floor / Gravity / Ceiling). */
  marketStructure: MarketStructure;
  diagnostics: {
    topTen: StrikeBin[];
    missingLabels: MissingLabelAudit[];
    weightsUsed: Record<string, number>;
  };
};

const SOURCE_WEIGHTS = {
  spy: 0.25,
  spx: 0.20,
  gamma: 0.15,
  magnet: 0.10,
  futures: 0.05,
  wallAgreement: 0.15,
  historical: 0.10,
};

function bandTolerance(price: number): number {
  // Match wall-agreement.ts band so cluster output stays consistent.
  return 0.0035 * price;
}

function roleFor(strike: number, price: number, tol: number): "support" | "resistance" | "magnet" {
  if (Math.abs(strike - price) <= tol) return "magnet";
  return strike < price ? "support" : "resistance";
}

function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n));
}

export function buildInstitutionalStrikeMap(args: {
  price: number;
  visibleRows: ScoredLike[];
  spyLevels: {
    callWall: number | null;
    putWall: number | null;
    magnet: number | null;
    gammaWall: number | null;
  };
  spxLevelsSpyEq: {
    callWall: number | null;
    putWall: number | null;
    magnet: number | null;
    gammaWall: number | null;
  };
  spxMarks?: { strike: number; label: string }[];
  esPriceSpyEq: number | null;
  wallAgreement: WallAgreementResult | null;
  history?: {
    gammaHitRate: number | null; // 0..100
    magnetHitRate: number | null; // 0..100
  };
  ticker?: string;
  spxConfirmAgrees?: boolean | null;
  esConfirmAgrees?: boolean | null;
}): StrikeMapResult {
  const { price, visibleRows, spyLevels, spxLevelsSpyEq, spxMarks = [], esPriceSpyEq, wallAgreement, history, ticker = "default", spxConfirmAgrees, esConfirmAgrees } = args;
  const tol = bandTolerance(price);

  // ── Normalisation references (per visible window) ──────────────────────────
  const maxCallOI = Math.max(1, ...visibleRows.map((r) => r.callOI));
  const maxPutOI = Math.max(1, ...visibleRows.map((r) => r.putOI));
  const maxGamma = Math.max(1e-9, ...visibleRows.map((r) => r.combinedGammaScore || 0));

  const gammaHit = history?.gammaHitRate != null ? history.gammaHitRate / 100 : 0.929;
  const magnetHit = history?.magnetHitRate != null ? history.magnetHitRate / 100 : 0.929;
  const histMultiplier = (gammaHit + magnetHit) / 2;

  // Pre-resolve SPX top-mark roles using bandTolerance grouping
  const bins: StrikeBin[] = visibleRows.map((r) => {
    const role0 = roleFor(r.strike, price, tol);
    const distancePct = ((r.strike - price) / price) * 100;
    const contributors: Contributor[] = [];
    let support = 0;
    let resistance = 0;
    let pull = 0;

    const addSupport = (label: string, w: number, side: "support" | "resistance" | "magnet" = "support", level?: number) => {
      support += w;
      contributors.push({ label, weight: w, side, level });
    };
    const addResist = (label: string, w: number, side: "support" | "resistance" | "magnet" = "resistance", level?: number) => {
      resistance += w;
      contributors.push({ label, weight: w, side, level });
    };
    const addMagnet = (label: string, w: number, level?: number) => {
      pull += w;
      contributors.push({ label, weight: w, side: "magnet", level });
    };

    // ── SPY OI ────────────────────────────────────────────────────────────
    const spyPutComp = (r.putOI / maxPutOI) * 10 * SOURCE_WEIGHTS.spy * 4;
    const spyCallComp = (r.callOI / maxCallOI) * 10 * SOURCE_WEIGHTS.spy * 4;
    if (spyPutComp > 0.1) addSupport("SPY Put OI", spyPutComp);
    if (spyCallComp > 0.1) addResist("SPY Call OI", spyCallComp);

    // ── SPY Gamma (combined) ──────────────────────────────────────────────
    const gammaRaw = (r.combinedGammaScore / maxGamma) * 10 * SOURCE_WEIGHTS.gamma * 4 * histMultiplier;
    if (gammaRaw > 0.1) {
      if (role0 === "resistance") addResist("SPY Gamma", gammaRaw);
      else if (role0 === "support") addSupport("SPY Gamma", gammaRaw);
      else addMagnet("SPY Gamma", gammaRaw);
    }

    // ── Membership badges (binary, large) ─────────────────────────────────
    const near = (lvl: number | null | undefined) =>
      lvl != null && Math.abs(r.strike - lvl) <= tol;

    if (near(spyLevels.callWall)) addResist("SPY Call Wall", 3, "resistance", spyLevels.callWall!);
    if (near(spyLevels.putWall)) addSupport("SPY Put Wall", 3, "support", spyLevels.putWall!);
    if (near(spyLevels.gammaWall)) {
      const w = 3 * histMultiplier;
      if (role0 === "support") addSupport("SPY Gamma Wall", w, "support", spyLevels.gammaWall!);
      else if (role0 === "resistance") addResist("SPY Gamma Wall", w, "resistance", spyLevels.gammaWall!);
      else addMagnet("SPY Gamma Wall", w, spyLevels.gammaWall!);
    }
    if (near(spyLevels.magnet)) addMagnet("SPY Magnet", 2 * histMultiplier, spyLevels.magnet!);

    if (near(spxLevelsSpyEq.callWall)) addResist("SPX Call Wall", 3 * SOURCE_WEIGHTS.spx * 6, "resistance", spxLevelsSpyEq.callWall!);
    if (near(spxLevelsSpyEq.putWall)) addSupport("SPX Put Wall", 3 * SOURCE_WEIGHTS.spx * 6, "support", spxLevelsSpyEq.putWall!);
    if (near(spxLevelsSpyEq.gammaWall)) {
      const w = 3 * SOURCE_WEIGHTS.spx * 6 * histMultiplier;
      if (role0 === "support") addSupport("SPX Gamma Wall", w, "support", spxLevelsSpyEq.gammaWall!);
      else if (role0 === "resistance") addResist("SPX Gamma Wall", w, "resistance", spxLevelsSpyEq.gammaWall!);
      else addMagnet("SPX Gamma Wall", w, spxLevelsSpyEq.gammaWall!);
    }
    if (near(spxLevelsSpyEq.magnet)) addMagnet("SPX Magnet", 2 * SOURCE_WEIGHTS.spx * 6 * histMultiplier, spxLevelsSpyEq.magnet!);

    // ── SPX top marks (other confirmation strikes) ────────────────────────
    for (const m of spxMarks) {
      if (Math.abs(r.strike - m.strike) <= tol) {
        const role = roleFor(m.strike, price, tol);
        const w = 1.2;
        if (role === "support") addSupport(`SPX · ${m.label}`, w, "support", m.strike);
        else if (role === "resistance") addResist(`SPX · ${m.label}`, w, "resistance", m.strike);
        else addMagnet(`SPX · ${m.label}`, w, m.strike);
      }
    }

    // ── ES futures level ──────────────────────────────────────────────────
    if (esPriceSpyEq != null && Math.abs(r.strike - esPriceSpyEq) <= tol) {
      const w = 2 * SOURCE_WEIGHTS.futures * 12;
      if (role0 === "support") addSupport("ES Futures", w, "support", esPriceSpyEq);
      else if (role0 === "resistance") addResist("ES Futures", w, "resistance", esPriceSpyEq);
      else addMagnet("ES Futures", w, esPriceSpyEq);
    }

    // ── Wall Agreement clusters ───────────────────────────────────────────
    if (wallAgreement) {
      for (const c of wallAgreement.clusters) {
        if (Math.abs(r.strike - c.strike) <= tol) {
          const w = c.strength * SOURCE_WEIGHTS.wallAgreement;
          if (c.role === "support") addSupport(`Wall Cluster ×${c.contributors.length}`, w, "support", c.strike);
          else if (c.role === "resistance") addResist(`Wall Cluster ×${c.contributors.length}`, w, "resistance", c.strike);
          else addMagnet(`Wall Cluster ×${c.contributors.length}`, w, c.strike);
        }
      }
    }

    const supportScore = clamp(support, 0, 10);
    const resistanceScore = clamp(resistance, 0, 10);
    const pullScore = clamp(pull, 0, 10);
    const totalScore = clamp(supportScore + resistanceScore + pullScore, 0, 10);

    // Per-source weights for the tooltip — normalised to fractions of total.
    const sumW = contributors.reduce((a, c) => a + c.weight, 0) || 1;
    const wOf = (matcher: (l: string) => boolean) =>
      contributors.filter((c) => matcher(c.label as string)).reduce((a, c) => a + c.weight, 0) / sumW;
    const weights = {
      spy: wOf((l) => l.startsWith("SPY ")),
      spx: wOf((l) => l.startsWith("SPX ")),
      gamma: wOf((l) => l.includes("Gamma")),
      magnet: wOf((l) => l.includes("Magnet")),
      futures: wOf((l) => l.startsWith("ES ")),
      wallAgreement: wOf((l) => l.startsWith("Wall Cluster")),
      historical: histMultiplier,
    };

    let clusterType: StrikeBin["clusterType"] = "Neutral";
    if (pullScore >= Math.max(supportScore, resistanceScore) && pullScore > 1) clusterType = "Magnet";
    else if (resistanceScore > supportScore && resistanceScore > 1) clusterType = "Resistance";
    else if (supportScore > 1) clusterType = "Support";

    return {
      strike: r.strike,
      distancePct,
      supportScore,
      resistanceScore,
      pullScore,
      totalScore,
      contributors,
      weights,
      clusterType,
    };
  });

  // ── Cluster grouping (already pre-grouped per strike row) ─────────────────
  const supportBins = [...bins].filter((b) => b.clusterType === "Support").sort((a, b) => b.supportScore - a.supportScore);
  const resistanceBins = [...bins].filter((b) => b.clusterType === "Resistance").sort((a, b) => b.resistanceScore - a.resistanceScore);
  const magnetBins = [...bins].filter((b) => b.clusterType === "Magnet").sort((a, b) => b.pullScore - a.pullScore);

  const toCluster = (b: StrikeBin, type: StrikeCluster["type"], strength: number): StrikeCluster => ({
    strike: b.strike,
    type,
    strength: Math.round(strength * 10) / 10,
    contributorCount: b.contributors.length,
    contributors: b.contributors,
  });

  const topSupport = supportBins.slice(0, 3).map((b) => toCluster(b, "Support", b.supportScore));
  const topResistance = resistanceBins.slice(0, 3).map((b) => toCluster(b, "Resistance", b.resistanceScore));
  const magnetCluster = magnetBins[0] ? toCluster(magnetBins[0], "Magnet", magnetBins[0].pullScore) : null;

  const primarySupport = topSupport[0]?.strike ?? spyLevels.putWall ?? null;
  const primaryResistance = topResistance[0]?.strike ?? spyLevels.callWall ?? null;

  // (v3.7) Directional Pull is computed AFTER market structure below
  // so it can target the gravity zone center.

  // ── Directional Pull (single source of truth via existing lib) ────────────
  // v3.7 — pass gravity zone as a target override below (after we compute it).
  // We compute marketStructure FIRST then recompute pull using the gravity target.

  // ── v3.7 Market Structure: Floor / Gravity / Ceiling ──────────────────────
  const oiMagnet = spyLevels.magnet ?? spxLevelsSpyEq.magnet ?? null;

  // Group adjacent strikes (within 2× tolerance) whose component score >= cutoff
  // into contiguous zones.
  function buildZones(
    scoreOf: (b: StrikeBin) => number,
    filterRole: (b: StrikeBin) => boolean,
    cutoffFrac = 0.55,
  ): Zone[] {
    const candidates = bins
      .filter((b) => filterRole(b) && scoreOf(b) > 0)
      .sort((a, b) => a.strike - b.strike);
    if (!candidates.length) return [];
    const peak = Math.max(...candidates.map(scoreOf));
    const cutoff = Math.max(1.5, peak * cutoffFrac);
    const groupTol = tol * 2.1; // allow adjacent strikes
    const zones: Zone[] = [];
    let cur: StrikeBin[] = [];
    const flush = () => {
      if (!cur.length) return;
      const strong = cur.filter((b) => scoreOf(b) >= cutoff);
      if (!strong.length) return;
      const strikes = strong.map((b) => b.strike).sort((a, b) => a - b);
      const low = strikes[0];
      const high = strikes[strikes.length - 1];
      const center = strong.reduce((acc, b) => acc + b.strike * scoreOf(b), 0) /
        strong.reduce((acc, b) => acc + scoreOf(b), 0);
      const strength = Math.max(...strong.map(scoreOf));
      const contributors = strong.flatMap((b) => b.contributors);
      zones.push({
        low,
        high,
        center: Math.round(center * 100) / 100,
        strikes,
        strength: Math.round(strength * 10) / 10,
        contributors,
      });
    };
    for (const b of candidates) {
      if (!cur.length || b.strike - cur[cur.length - 1].strike <= groupTol) {
        cur.push(b);
      } else {
        flush();
        cur = [b];
      }
    }
    flush();
    return zones.sort((a, b) => b.strength - a.strength);
  }

  // Floor: support zones strictly below price
  const floorZones = buildZones(
    (b) => b.supportScore,
    (b) => b.strike < price,
  );
  const floor = floorZones[0] ?? null;

  // Ceiling: resistance zones strictly above price
  const ceilingZones = buildZones(
    (b) => b.resistanceScore,
    (b) => b.strike > price,
  );
  const ceiling = ceilingZones[0] ?? null;

  // Gravity: zones of strongest combined pull (magnet pressure) anywhere
  const gravityZones = buildZones(
    (b) => b.pullScore + b.totalScore * 0.25,
    () => true,
    0.6,
  );
  const gravityZone = gravityZones[0] ?? null;
  const gravityCenter = gravityZone?.center ?? null;

  const oiMagnetAgreesWithGravity = !!(
    oiMagnet != null &&
    gravityZone &&
    oiMagnet >= gravityZone.low - tol &&
    oiMagnet <= gravityZone.high + tol
  );
  const oiMagnetVsGravityPct =
    oiMagnet != null && gravityCenter != null
      ? +(((oiMagnet - gravityCenter) / price) * 100).toFixed(2)
      : null;

  // ── v4.0 GRAVITY STATE ENGINE ─────────────────────────────────────────────
  const insideGravity = !!(gravityZone && price >= gravityZone.low && price <= gravityZone.high);
  const now = Date.now();
  const histKey = ticker || "default";
  const hist = (PRICE_HISTORY.get(histKey) ?? []).filter((h) => now - h.t < HISTORY_MS);
  hist.push({ t: now, price, insideGravity });
  if (hist.length > HISTORY_MAX) hist.splice(0, hist.length - HISTORY_MAX);
  PRICE_HISTORY.set(histKey, hist);
  const wasInsideRecently = hist.slice(0, -1).some((h) => h.insideGravity);

  let state: GravityState = "No Gravity";
  let stateIcon = "·";
  let stateTone: MarketStructure["stateTone"] = "neutral";
  if (gravityZone) {
    if (ceiling && price > ceiling.high) {
      state = "Escaping Up"; stateIcon = "🚀"; stateTone = "bull";
    } else if (floor && price < floor.low) {
      state = "Escaping Down"; stateIcon = "🚀"; stateTone = "bear";
    } else if (insideGravity) {
      state = "Pinning Inside Gravity"; stateIcon = "🟡"; stateTone = "magnet";
    } else if (wasInsideRecently) {
      state = "Rejecting From Gravity"; stateIcon = "🔴"; stateTone = "bear";
    } else {
      state = "Pulling Into Gravity"; stateIcon = "🟢"; stateTone = "bull";
    }
  }

  // ── v4.0 LIKELY PATH (state-aware) ────────────────────────────────────────
  const zLabel = gravityZone
    ? (gravityZone.low === gravityZone.high ? `${gravityZone.low}` : `${gravityZone.low}–${gravityZone.high}`)
    : "—";
  const likelyPath = (() => {
    if (!gravityZone) return null;
    switch (state) {
      case "Pulling Into Gravity":
        return `${price.toFixed(2)} → ${gravityZone.center.toFixed(2)}`;
      case "Pinning Inside Gravity":
        return `${gravityZone.low} ↔ ${gravityZone.high} rotation`;
      case "Rejecting From Gravity":
        return price < gravityZone.low && floor
          ? `${gravityZone.low} → ${floor.high} → ${floor.low}`
          : price > gravityZone.high && ceiling
            ? `${gravityZone.high} → ${ceiling.low} → ${ceiling.high}`
            : `Rejecting ${zLabel}`;
      case "Escaping Up":
        return `${gravityZone.high} → ${ceiling?.low ?? "—"}${ceiling ? ` → ${ceiling.high}` : ""}`;
      case "Escaping Down":
        return `${gravityZone.low} → ${floor?.high ?? "—"}${floor ? ` → ${floor.low}` : ""}`;
      default:
        return `Inside gravity ${zLabel}`;
    }
  })();

  // ── v4.0 BREAKOUT PROBABILITIES ───────────────────────────────────────────
  const breakoutOdds = (() => {
    const factors: string[] = [];
    let stay = 50;
    let upBias = 0; // positive = leans up, negative = leans down
    if (gravityZone) {
      const span = Math.max(0.01, gravityZone.high - gravityZone.low);
      const distFromLow = (price - gravityZone.low) / span; // can be < 0 or > 1
      const distFromHigh = (gravityZone.high - price) / span;
      // Wall agreement strength → strengthens stay
      if (wallAgreement?.consensusStrength != null) {
        const cs = wallAgreement.consensusStrength;
        stay += Math.min(20, cs * 2);
        factors.push(`Wall agreement ${cs.toFixed(1)}/10 → +stay`);
      }
      // Historical hit rate (gamma/magnet pin behaviour)
      const hitAvg = (gammaHit + magnetHit) / 2;
      stay += (hitAvg - 0.5) * 30;
      factors.push(`Historical pin ${(hitAvg * 100).toFixed(0)}%`);
      // Distance from gravity edges — closer to an edge → easier to break
      if (insideGravity) {
        const edge = Math.min(distFromLow, distFromHigh);
        stay -= (0.5 - edge) * 25;
        upBias += (distFromLow - 0.5) * 20; // top of zone leans up
      } else if (price < gravityZone.low) {
        stay -= 15;
        upBias += 15;
        factors.push("Below gravity → likely pull up");
      } else {
        stay -= 15;
        upBias -= 15;
        factors.push("Above gravity → likely pull down");
      }
      // Gamma concentration in zone
      const gammaInZone = bins
        .filter((b) => b.strike >= gravityZone.low && b.strike <= gravityZone.high)
        .reduce((a, b) => a + b.weights.gamma, 0);
      if (gammaInZone > 0.5) {
        stay += 8;
        factors.push("Gamma concentration in zone → +stay");
      }
      // External confirmations
      if (spxConfirmAgrees === true) { factors.push("SPX confirms"); }
      if (spxConfirmAgrees === false) { stay -= 6; factors.push("SPX conflict"); }
      if (esConfirmAgrees === true) { factors.push("ES confirms"); }
      if (esConfirmAgrees === false) { stay -= 6; factors.push("ES conflict"); }
      // Ceiling/floor strength reduces break in that direction
      if (ceiling) upBias -= Math.min(10, ceiling.strength);
      if (floor) upBias += Math.min(10, floor.strength);
    } else {
      factors.push("No gravity zone — odds unreliable");
    }
    stay = clamp(stay, 15, 85);
    const breakTotal = 100 - stay;
    // Map upBias [-30..30] → up share of breakTotal
    const upShare = clamp(0.5 + upBias / 60, 0.05, 0.95);
    const up = Math.round(breakTotal * upShare);
    const down = Math.round(breakTotal - up);
    return { stay: Math.round(stay), up, down, factors };
  })();

  // Canonical primary support / resistance for the entire app:
  // prefer Floor.high / Ceiling.low (zone edges) → fall back to top clusters.
  const canonicalSupport = floor?.high ?? primarySupport;
  const canonicalResistance = ceiling?.low ?? primaryResistance;

  const marketStructure: MarketStructure = {
    floor,
    gravityZone,
    gravityCenter,
    ceiling,
    oiMagnet,
    oiMagnetAgreesWithGravity,
    oiMagnetVsGravityPct,
    likelyPath,
    state,
    stateIcon,
    stateTone,
    breakoutOdds,
    primarySupport: canonicalSupport,
    primaryResistance: canonicalResistance,
  };

  // ── Directional Pull — target gravity zone first ──────────────────────────
  const pull = computeDirectionalPull({
    price,
    magnet: gravityCenter ?? oiMagnet,
    gammaWall: spyLevels.gammaWall ?? spxLevelsSpyEq.gammaWall ?? null,
    rangeMid:
      primarySupport != null && primaryResistance != null
        ? (primarySupport + primaryResistance) / 2
        : null,
    magnetHitRate: magnetHit,
    gammaHitRate: gammaHit,
  });

  // ── Missing-label audit ───────────────────────────────────────────────────
  const renderedLabels = new Set<string>();
  for (const b of bins) for (const c of b.contributors) renderedLabels.add(String(c.label));
  const expected: Array<{ label: LabelKind; expectedLevel: number | null }> = [
    { label: "SPY Put Wall", expectedLevel: spyLevels.putWall ?? null },
    { label: "SPY Call Wall", expectedLevel: spyLevels.callWall ?? null },
    { label: "SPY Gamma Wall", expectedLevel: spyLevels.gammaWall ?? null },
    { label: "SPY Magnet", expectedLevel: spyLevels.magnet ?? null },
    { label: "SPX Put Wall", expectedLevel: spxLevelsSpyEq.putWall ?? null },
    { label: "SPX Call Wall", expectedLevel: spxLevelsSpyEq.callWall ?? null },
    { label: "SPX Gamma Wall", expectedLevel: spxLevelsSpyEq.gammaWall ?? null },
    { label: "SPX Magnet", expectedLevel: spxLevelsSpyEq.magnet ?? null },
    { label: "ES Futures", expectedLevel: esPriceSpyEq },
    { label: "Price", expectedLevel: price },
  ];
  const missingLabels: MissingLabelAudit[] = expected.map((e) => ({
    label: e.label,
    expectedLevel: e.expectedLevel,
    rendered:
      e.label === "Price"
        ? true
        : e.expectedLevel == null
          ? false
          : renderedLabels.has(e.label),
  }));

  const topTen = [...bins].sort((a, b) => b.totalScore - a.totalScore).slice(0, 10);

  return {
    bins,
    topSupport,
    topResistance,
    magnetCluster,
    primarySupport,
    primaryResistance,
    magnet: oiMagnet,
    gammaWall: spyLevels.gammaWall ?? spxLevelsSpyEq.gammaWall ?? null,
    pull,
    marketStructure,
    diagnostics: {
      topTen,
      missingLabels,
      weightsUsed: SOURCE_WEIGHTS,
    },
  };
}

// Loose row shape — we only need OI + gamma fields.
export type ScoredLike = Pick<
  StrikeRow,
  "strike" | "callOI" | "putOI" | "combinedGammaScore"
>;
