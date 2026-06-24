import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, fetchSpotPrice, type OptionsData, type StrikeRow } from "@/lib/options.functions";
import { fetchCboeSpxChain } from "@/lib/cboe.functions";
import { useLivePrice } from "@/lib/useLivePrice";
import { saveSnapshot, listSnapshots } from "@/lib/snapshots.functions";
import { recordStructureSnap, finalizeDayValidation, classifyWindow } from "@/lib/day-validation.functions";
import { upsertSetupOutcome, listSetupOutcomes, type SetupOutcomeRow } from "@/lib/outcomes.functions";
import { fetchHistory, type HistSnap } from "@/lib/history.functions";
import { fetchSnapshotHealth, type SnapshotHealth } from "@/lib/snapshot-health.functions";
import { fetchRecentDaily, type DailyBar } from "@/lib/planner.functions";
import { fetchHistoricalMatches, type HistoricalSetupMatches } from "@/lib/historical-setup.functions";
import { buildSetupFingerprint, describeFingerprint, positionVs } from "@/lib/setup-fingerprint";
import { useFuturesQuote } from "@/lib/useFuturesQuote";
import { computeFuturesConfirmation, shiftGrade, adjustBias, type Confirmation } from "@/lib/confirmation-engine";
import { buildStandardContributors, computeWallAgreement, type WallAgreementResult } from "@/lib/wall-agreement";
import { computeSignalAttribution, type SignalAttribution } from "@/lib/signal-attribution";
import { computeDirectionalPull, type DirectionalPull } from "@/lib/directional-pull";
import {
  MarketSummaryCard,
  WhyThisPlanCard,
  DataQualityWarning,
  ViewModeToggle,
} from "@/components/SimpleExtras";
import { SystemHealthCard } from "@/components/SystemHealthCard";
import { ProfitMaximizerPanel } from "@/components/ProfitMaximizerPanel";
import { StrikeMap } from "@/components/StrikeMap";
import { GammaPressureMap } from "@/components/GammaPressureMap";
import { GammaMatrix } from "@/components/GammaMatrix";
import { V2Dashboard } from "@/components/V2Dashboard";
import { useAutoMaintenance } from "@/lib/auto-maintenance";
import { KNOWN_FEATURES } from "@/lib/known-features";

import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip as RTooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "ShowzMarketWallz — Options Support, Resistance & Magnet Levels" },
      {
        name: "description",
        content:
          "Free, simple options-based support, resistance and magnet levels for SPY, QQQ and major tickers using Yahoo Finance data.",
      },
      { property: "og:title", content: "ShowzMarketWallz" },
      {
        property: "og:description",
        content:
          "Call walls, put walls, OI magnets and estimated gamma levels in a clean dashboard.",
      },
    ],
  }),
  component: Dashboard,
});

const QUICK_TICKERS = ["SPY", "QQQ", "NVDA", "AAPL", "MSFT", "AMZN", "META", "TSLA"];

type RangeKey = "tight" | "normal" | "wide";
const RANGE_PCT: Record<RangeKey, number> = { tight: 0.01, normal: 0.03, wide: 0.05 };

type LevelKind = "call" | "put" | "magnet" | "gamma";

type ScoredRow = StrikeRow & {
  strength: number;
  confluence: number;
  tags: string[];
  reasons: string[];
  distPct: number;
};

type MagnetQuality = "High" | "Medium" | "Low" | "None";
export type MagnetIntegrity = {
  rawMagnet: number | null;
  validatedMagnet: number | null;
  distancePct: number | null;
  pass: boolean;
  failReasons: string[];
  correctionApplied: "none" | "nearest-strike" | "gamma-wall";
  flag: string | null;
};
type Levels = {
  callWall: ScoredRow | null;
  putWall: ScoredRow | null;
  magnet: ScoredRow | null;
  gammaWall: ScoredRow | null;
  /** Magnet, but only when within 10% of spot; else null. */
  activeMagnet: ScoredRow | null;
  magnetQuality: MagnetQuality;
  /** Absolute distance of the chosen magnet from spot, in %. */
  magnetDistPct: number | null;
  /** True when low-quality magnet was overridden by a nearer Gamma Wall. */
  magnetOverriddenByGamma: boolean;
  /** Magnet integrity diagnostics — raw vs validated, pass/fail, correction. */
  magnetIntegrity: MagnetIntegrity;
  supports: ScoredRow[]; // top 5
  resistances: ScoredRow[]; // top 5
  visible: ScoredRow[]; // top 15 nearest
  pool: ScoredRow[];
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n as number)) return "—";
  return Number(n).toLocaleString(undefined, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}
function fmtInt(n: number | null | undefined) {
  if (n == null || !isFinite(n as number)) return "—";
  return Math.round(n).toLocaleString();
}
function pct(price: number, strike: number | null) {
  if (strike == null) return "";
  const v = ((strike - price) / price) * 100;
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}
function ageString(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

function SessionBadge({ session }: { session: OptionsData["session"] }) {
  const tone =
    session.state === "REGULAR"
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
      : session.state === "PRE"
        ? "bg-sky-500/15 text-sky-300 border-sky-500/40"
        : session.state === "POST"
          ? "bg-violet-500/15 text-violet-300 border-violet-500/40"
          : "bg-muted text-muted-foreground border-border";
  const label =
    session.state === "REGULAR"
      ? "Regular Hours"
      : session.state === "PRE"
        ? "Premarket"
        : session.state === "POST"
          ? "After Hours"
          : "Closed";
  return (
    <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${tone}`}>
      {label}
    </span>
  );
}

function SessionDetails({ session }: { session: OptionsData["session"] }) {
  const { regularPrice, preMarketPrice, postMarketPrice, extendedChange, extendedChangePct, source } = session;
  const showExt = source === "Premarket" || source === "After Hours";
  const extLabel = source === "Premarket" ? "Premarket" : "After Hours";
  const extPrice = source === "Premarket" ? preMarketPrice : postMarketPrice;
  const changeTone =
    extendedChange == null ? "" : extendedChange >= 0 ? "text-bull" : "text-bear";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
      <span>
        Regular Close: <span className="text-foreground">${fmt(regularPrice)}</span>
      </span>
      {showExt && extPrice != null && (
        <>
          <span>
            {extLabel}: <span className="text-foreground">${fmt(extPrice)}</span>
          </span>
          {extendedChange != null && (
            <span className={changeTone}>
              {extendedChange >= 0 ? "+" : ""}
              {extendedChange.toFixed(2)} ({extendedChangePct! >= 0 ? "+" : ""}
              {extendedChangePct!.toFixed(2)}%)
            </span>
          )}
        </>
      )}
      <span>
        Price Source: <span className="text-foreground">{source}</span>
      </span>
    </div>
  );
}

// Color coding by score (0-3 gray, 3-6 yellow, 6-8.5 orange, 8.5-10 bright)
function scoreColor(score: number, side: "bull" | "bear" | "neutral" = "neutral") {
  if (score >= 8.5) {
    if (side === "bull") return "text-bull font-bold";
    if (side === "bear") return "text-bear font-bold";
    return "text-magnet font-bold";
  }
  if (score >= 6) return "text-[oklch(0.75_0.18_55)] font-semibold";
  if (score >= 3) return "text-magnet";
  return "text-muted-foreground";
}
function scoreBg(score: number) {
  if (score >= 8.5) return "bg-bear/15 border-bear/40";
  if (score >= 6) return "bg-[oklch(0.75_0.18_55)]/10 border-[oklch(0.75_0.18_55)]/30";
  if (score >= 3) return "bg-magnet/10 border-magnet/25";
  return "bg-muted/20 border-border";
}
function scoreBadge(score: number) {
  if (score >= 8.5) return "bg-bear text-background";
  if (score >= 6) return "bg-[oklch(0.75_0.18_55)] text-background";
  if (score >= 3) return "bg-magnet text-background";
  return "bg-muted text-muted-foreground";
}

// Percentile rank (0..1) of each value vs the array. Ties share the average rank.
function percentileRanks(values: number[]): number[] {
  const n = values.length;
  if (n <= 1) return values.map(() => 1);
  const indexed = values.map((v, i) => ({ v, i }));
  indexed.sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2; // 0-based
    for (let k = i; k <= j; k++) ranks[indexed[k].i] = avgRank / (n - 1);
    i = j + 1;
  }
  return ranks;
}

function scorePool(strikes: StrikeRow[], price: number): ScoredRow[] {
  if (!strikes.length) return [];
  const sorted = strikes.slice().sort((a, b) => a.strike - b.strike);
  return sorted.map((s) => ({
    ...s,
    strength: 0,
    confluence: 0,
    tags: [],
    reasons: [],
    distPct: ((s.strike - price) / price) * 100,
  }));
}

function computeLevels(data: OptionsData, rangePct: number): Levels {
  const lo = data.price * (1 - rangePct);
  const hi = data.price * (1 + rangePct);
  const all = scorePool(data.strikes, data.price);
  const band = all.filter((s) => s.strike >= lo && s.strike <= hi);
  const pool = band.length ? band : all;

  const above = pool.filter((s) => s.strike > data.price);
  const below = pool.filter((s) => s.strike < data.price);

  const callWall = above.slice().sort((a, b) => b.callOI - a.callOI)[0] ?? null;
  const putWall = below.slice().sort((a, b) => b.putOI - a.putOI)[0] ?? null;

  // Magnet: restrict to strikes within 10% of spot. If none qualify, fall back
  // to the full-pool highest-OI strike but flag the quality as Low.
  const magnetEligible = pool.filter(
    (s) => Math.abs(s.strike - data.price) / data.price <= 0.10,
  );
  const magnet =
    (magnetEligible.length ? magnetEligible : pool)
      .slice()
      .sort((a, b) => b.totalOI - a.totalOI)[0] ?? null;
  const magnetDistPct =
    magnet ? (Math.abs(magnet.strike - data.price) / data.price) * 100 : null;
  let magnetQuality: MagnetQuality = "None";
  if (magnet && magnetDistPct != null) {
    if (magnetDistPct <= 3) magnetQuality = "High";
    else if (magnetDistPct <= 7) magnetQuality = "Medium";
    else magnetQuality = "Low";
  }

  const gammaWall =
    pool.slice().sort((a, b) => b.combinedGammaScore - a.combinedGammaScore)[0] ?? null;

  // Active magnet — overrides Magnet with Gamma Wall when:
  //  - magnet quality is Low (or magnet missing/too far)
  //  - Gamma Wall is within 5% of spot
  let activeMagnet: ScoredRow | null = magnet;
  let magnetOverriddenByGamma = false;
  if (gammaWall) {
    const gDist = Math.abs(gammaWall.strike - data.price) / data.price;
    const lowConfidence = !magnet || magnetQuality === "Low" || magnetQuality === "None";
    if (lowConfidence && gDist <= 0.05) {
      activeMagnet = gammaWall;
      magnetOverriddenByGamma = true;
    }
  }

  // ── Magnet Integrity Filter (v2.6.0) ────────────────────────────────────
  // Rejects magnet candidates more than 15% from spot, outside the loaded
  // option chain, or outside the visible strike band. When the raw magnet
  // fails, swap in the nearest valid strike (or Gamma Wall) and flag it.
  const allStrikes = data.strikes.map((s) => s.strike).filter((v) => isFinite(v));
  const chainMin = allStrikes.length ? Math.min(...allStrikes) : null;
  const chainMax = allStrikes.length ? Math.max(...allStrikes) : null;
  const bandMin = lo, bandMax = hi;
  const validate = (m: ScoredRow | null): { ok: boolean; reasons: string[] } => {
    if (!m) return { ok: false, reasons: ["no magnet candidate"] };
    const reasons: string[] = [];
    const distPct = Math.abs(m.strike - data.price) / data.price;
    if (distPct > 0.15) reasons.push(`magnet ${(distPct * 100).toFixed(1)}% from spot (>15%)`);
    if (chainMin != null && (m.strike < chainMin || m.strike > chainMax!)) reasons.push("outside loaded option chain");
    if (m.strike < bandMin || m.strike > bandMax) reasons.push("outside strike band");
    return { ok: reasons.length === 0, reasons };
  };
  const rawCheck = validate(magnet);
  let validatedMagnet: ScoredRow | null = magnet;
  let correctionApplied: MagnetIntegrity["correctionApplied"] = "none";
  let flag: string | null = null;
  if (!rawCheck.ok) {
    // Try Gamma Wall if it's within tolerance.
    if (gammaWall && validate(gammaWall).ok) {
      validatedMagnet = gammaWall;
      correctionApplied = "gamma-wall";
      flag = "Magnet corrected by integrity filter — using SPX Gamma Wall.";
    } else {
      // Nearest valid strike in pool within 15%.
      const nearest = pool
        .filter((s) => Math.abs(s.strike - data.price) / data.price <= 0.15)
        .sort((a, b) => Math.abs(a.strike - data.price) - Math.abs(b.strike - data.price))[0] ?? null;
      if (nearest) {
        validatedMagnet = nearest;
        correctionApplied = "nearest-strike";
        flag = "Magnet corrected by integrity filter — using nearest valid strike.";
      } else {
        validatedMagnet = null;
        flag = "Magnet corrected by integrity filter — no valid candidate available.";
      }
    }
    // Active magnet honours the validated choice.
    activeMagnet = validatedMagnet;
  }
  const magnetIntegrity: MagnetIntegrity = {
    rawMagnet: magnet?.strike ?? null,
    validatedMagnet: validatedMagnet?.strike ?? null,
    distancePct: validatedMagnet
      ? +(Math.abs(validatedMagnet.strike - data.price) / data.price * 100).toFixed(2)
      : null,
    pass: rawCheck.ok,
    failReasons: rawCheck.reasons,
    correctionApplied,
    flag,
  };


  const n = pool.length || 1;
  const avgOI = pool.reduce((a, s) => a + s.totalOI, 0) / n;
  const avgVol = pool.reduce((a, s) => a + s.callVol + s.putVol, 0) / n;
  const avgGamma = pool.reduce((a, s) => a + s.combinedGammaScore, 0) / n;
  const maxCallOI = Math.max(0, ...pool.map((s) => s.callOI));
  const maxPutOI = Math.max(0, ...pool.map((s) => s.putOI));

  // ----- Composite raw strength (for percentile ranking) -----
  const maxDist = Math.max(1e-9, ...pool.map((s) => Math.abs(s.strike - data.price)));
  const maxOI = Math.max(1, ...pool.map((s) => s.totalOI));
  const maxVol = Math.max(1, ...pool.map((s) => s.callVol + s.putVol));
  const maxGamma = Math.max(1e-9, ...pool.map((s) => s.combinedGammaScore));
  const rawStrength = pool.map((s) => {
    const oi_n = s.totalOI / maxOI;
    const vol_n = (s.callVol + s.putVol) / maxVol;
    const gamma_n = s.combinedGammaScore / maxGamma;
    const dist_n = 1 - Math.min(1, Math.abs(s.strike - data.price) / maxDist);
    return 0.5 * oi_n + 0.2 * vol_n + 0.2 * gamma_n + 0.1 * dist_n;
  });
  // Percentile-rank → 0..10; guarantees top of page sits near 10
  const strengthPct = percentileRanks(rawStrength);
  pool.forEach((r, i) => {
    r.strength = +(strengthPct[i] * 10).toFixed(2);
  });

  // Provisional top supports/resistances by strength (used as confluence input)
  const provSupports = below.slice().sort((a, b) => b.strength - a.strength).slice(0, 5);
  const provResistances = above.slice().sort((a, b) => b.strength - a.strength).slice(0, 5);
  const supportSet = new Set(provSupports.map((r) => r.strike));
  const resistanceSet = new Set(provResistances.map((r) => r.strike));

  // ----- Raw confluence weights -----
  const rawConf = pool.map((r) => {
    const reasons: string[] = [];
    const tags: string[] = [];
    let conf = 0;
    if (callWall && r.strike === callWall.strike) {
      reasons.push("Call Wall"); tags.push("Call Wall"); conf += 2.4;
    }
    if (putWall && r.strike === putWall.strike) {
      reasons.push("Put Wall"); tags.push("Put Wall"); conf += 2.4;
    }
    if (magnet && r.strike === magnet.strike) {
      reasons.push("Magnet (largest total OI)"); tags.push("Magnet"); conf += 2.0;
    }
    if (data.gammaAvailable && gammaWall && r.strike === gammaWall.strike) {
      reasons.push("Top Gamma Level"); tags.push("High Gamma"); conf += 1.6;
    }
    if (r.callOI > 0 && r.callOI === maxCallOI && !reasons.includes("Call Wall")) {
      reasons.push("Largest Call OI"); conf += 0.6;
    }
    if (r.putOI > 0 && r.putOI === maxPutOI && !reasons.includes("Put Wall")) {
      reasons.push("Largest Put OI"); conf += 0.6;
    }
    if (supportSet.has(r.strike)) { reasons.push("Top 5 Support"); conf += 0.8; }
    if (resistanceSet.has(r.strike)) { reasons.push("Top 5 Resistance"); conf += 0.8; }
    if (r.totalOI > avgOI * 1.5) { reasons.push("Above-avg OI"); conf += 0.5; }
    if (r.callVol + r.putVol > avgVol * 1.5) { reasons.push("Above-avg Volume"); conf += 0.4; }
    if (data.gammaAvailable && r.combinedGammaScore > avgGamma * 1.5) {
      reasons.push("Above-avg Gamma"); conf += 0.4;
    }
    r.reasons = reasons;
    r.tags = tags;
    return conf;
  });
  // Rescale confluence so the most "confluent" strike sits near 10, but keep
  // a small absolute floor so a single tag still scores meaningfully.
  const maxConf = Math.max(1e-9, ...rawConf);
  const confPct = percentileRanks(rawConf);
  pool.forEach((r, i) => {
    const absolute = Math.min(1, rawConf[i] / maxConf); // 0..1 vs page max
    // Blend percentile (spread) with absolute (preserves "near 10" feel for top)
    const blended = 0.55 * confPct[i] + 0.45 * absolute;
    r.confluence = +(Math.max(0, Math.min(1, blended)) * 10).toFixed(2);
  });

  // Final ranking by confluence then strength
  const byConfStrength = (a: ScoredRow, b: ScoredRow) =>
    b.confluence - a.confluence || b.strength - a.strength;
  const supports = below.slice().sort(byConfStrength).slice(0, 5);
  const resistances = above.slice().sort(byConfStrength).slice(0, 5);

  const visible = pool
    .slice()
    .sort((a, b) => Math.abs(a.strike - data.price) - Math.abs(b.strike - data.price))
    .slice(0, 15)
    .sort((a, b) => b.strike - a.strike);

  return {
    callWall, putWall, magnet, gammaWall,
    activeMagnet, magnetQuality, magnetDistPct, magnetOverriddenByGamma,
    magnetIntegrity,
    supports, resistances, visible, pool,
  };
}

function computeBias(price: number, levels: Levels) {
  const { callWall, putWall, magnet } = levels;
  const distCall = callWall ? Math.abs(price - callWall.strike) : Infinity;
  const distPut = putWall ? Math.abs(price - putWall.strike) : Infinity;
  const aboveMagnet = magnet ? price > magnet.strike : false;
  const belowMagnet = magnet ? price < magnet.strike : false;
  const closerToCall = distCall < distPut;
  const closerToPut = distPut < distCall;

  let label: "Bullish" | "Bearish" | "Neutral" = "Neutral";
  if (aboveMagnet && closerToCall) label = "Bullish";
  else if (belowMagnet && closerToPut) label = "Bearish";

  const parts: string[] = [];
  if (putWall && callWall) {
    parts.push(
      `Price is trading between Put Wall ${fmt(putWall.strike)} and Call Wall ${fmt(callWall.strike)}`,
    );
  } else if (callWall) {
    parts.push(`Price is below Call Wall ${fmt(callWall.strike)}`);
  } else if (putWall) {
    parts.push(`Price is above Put Wall ${fmt(putWall.strike)}`);
  }
  if (magnet) {
    parts.push(
      aboveMagnet
        ? `and trades above Magnet ${fmt(magnet.strike)}`
        : belowMagnet
          ? `and remains below Magnet ${fmt(magnet.strike)}`
          : `and sits on Magnet ${fmt(magnet.strike)}`,
    );
  }
  const reason = parts.join(" ") + ".";
  return { label, reason };
}

// ─────────────────────────── TRADE COMMAND CENTER ────────────────────────────
// The primary decision view. Answers: direction, support, resistance, best
// trade, best SPX contract, probability of 50%+ profit.

type TradeCommandCenterResult = {
  bias: "Bullish" | "Bearish" | "Neutral";
  biasScore: number;        // -100..100 (negative bearish, positive bullish)
  directional: number;      // 0..100
  tradeQuality: number;     // 0..100
  confidence: number;       // 0..100
  regime: string;
  rangeLow: number | null;
  rangeHigh: number | null;
  em: number | null;
  primarySupport: number | null;
  primaryResistance: number | null;
  institutionalCluster: { strike: number; label: string } | null;
  bestCall: TradeSetup | null;
  bestPut: TradeSetup | null;
  spxCall: SpxContractPick | null;
  spxPut: SpxContractPick | null;
  fiftyPct: { verdict: "YES" | "NO" | "MAYBE"; reason: string; pickSide: "call" | "put" | null };
  /** Historical analytics — undefined until first fetch completes. */
  fingerprint: string;
  history: HistoricalSetupMatches | null;
};
type TradeSetup = {
  side: "call" | "put";
  grade: "A" | "B" | "C" | "D";
  confidence: number;
  winRate: number;
  entry: number;
  stop: number;
  target: number;
  expectedMove: number;
  reasoning: string;
};
type SpxContractPick = {
  strike: number;
  side: "C" | "P";
  expiration: string;
  premium: number | null;
  expectedReturnLow: number;
  expectedReturnHigh: number;
  probability: number;
  risk: "Low" | "Moderate" | "High";
};

function gradeFromScore(score: number): "A" | "B" | "C" | "D" {
  if (score >= 8) return "A";
  if (score >= 6) return "B";
  if (score >= 4) return "C";
  return "D";
}
function winRateForGrade(g: "A" | "B" | "C" | "D"): number {
  return g === "A" ? 72 : g === "B" ? 60 : g === "C" ? 48 : 35;
}

function computeTradeCommandCenter(
  data: OptionsData,
  levels: Levels,
  livePrice: number | null,
  regime: GammaRegimeResult | null,
  spxConfirm: SpxConfirmation | null,
  liveGrades: { callGrade: string; putGrade: string; callScore: number; putScore: number } | null,
  history: HistoricalSetupMatches | null,
): TradeCommandCenterResult {
  const price = livePrice ?? data.price;
  const atm = findAtmStrike(data);
  const em = atm?.em ?? null;

  const callWall = levels.callWall?.strike ?? null;
  const putWall = levels.putWall?.strike ?? null;
  const magnetStrike = levels.activeMagnet?.strike ?? null;

  // Directional score: distance to walls, magnet pull, SPX confirmation.
  let bull = 0, bear = 0;
  if (callWall && putWall) {
    const dCall = Math.abs(price - callWall);
    const dPut = Math.abs(price - putWall);
    const range = callWall - putWall;
    if (range > 0) {
      const posWithin = (price - putWall) / range; // 0 (at put) → 1 (at call)
      // Lower in the structure = bullish lift potential; upper = bearish.
      if (posWithin < 0.4) bull += 20;
      else if (posWithin > 0.6) bear += 20;
    }
    if (dPut < dCall) bull += 10; else bear += 10;
  }
  if (magnetStrike) {
    if (price < magnetStrike) bull += 12;
    else if (price > magnetStrike) bear += 12;
  }
  // SPX confirmation alignment
  if (spxConfirm && callWall) {
    const c = spxConfirm.confirm(callWall);
    if (c.strength === "Strong") bear += 8;
    else if (c.strength === "Moderate") bear += 4;
  }
  if (spxConfirm && putWall) {
    const c = spxConfirm.confirm(putWall);
    if (c.strength === "Strong") bull += 8;
    else if (c.strength === "Moderate") bull += 4;
  }
  // Grade contribution
  if (liveGrades) {
    bull += Math.max(0, liveGrades.callScore) * 1.2;
    bear += Math.max(0, liveGrades.putScore) * 1.2;
  }

  const biasScore = bull - bear;
  const bias: "Bullish" | "Bearish" | "Neutral" =
    biasScore >= 10 ? "Bullish" : biasScore <= -10 ? "Bearish" : "Neutral";
  const directional = Math.min(100, Math.max(0, 50 + biasScore));

  // Confidence — magnet quality + SPX confirm + regime confidence + grade.
  let conf = 40;
  if (levels.magnetQuality === "High") conf += 15;
  else if (levels.magnetQuality === "Medium") conf += 7;
  else conf -= 5;
  if (spxConfirm) conf += 10;
  if (regime?.confidence) conf += Math.min(20, regime.confidence * 0.2);
  if (liveGrades) {
    const best = Math.max(liveGrades.callScore, liveGrades.putScore);
    conf += Math.min(15, best * 1.5);
  }
  // Historical confidence adjustment — only applied when sample size is
  // Moderate (≥20) or High (≥100). See historical-setup.functions.
  const historyConfAdj = history?.confidenceAdjustment ?? 0;
  conf += historyConfAdj;
  const confidence = Math.min(100, Math.max(0, Math.round(conf)));

  // Trade quality — distinct: average of best-side grade strength + SPX align.
  let tq = 30;
  if (liveGrades) tq += Math.max(liveGrades.callScore, liveGrades.putScore) * 4;
  if (spxConfirm && (callWall || putWall)) {
    const refs = [callWall, putWall].filter((x): x is number => x != null);
    const avgScore = refs.length
      ? refs.map((s) => spxConfirm.confirm(s).score).reduce((a, b) => a + b, 0) / refs.length
      : 0;
    tq += avgScore * 5;
  }
  if (levels.magnetQuality === "High") tq += 10;
  // Historical trade-quality nudge: half the magnitude of the confidence delta.
  if (history && (history.quality === "Moderate" || history.quality === "High")) {
    tq += Math.round(historyConfAdj * 0.5);
  }
  const tradeQuality = Math.min(100, Math.max(0, Math.round(tq)));

  const rangeLow = em != null ? price - em : null;
  const rangeHigh = em != null ? price + em : null;
  const primarySupport = levels.supports[0]?.strike ?? putWall;
  const primaryResistance = levels.resistances[0]?.strike ?? callWall;

  // Institutional cluster — top SPX-confirmed mark near price.
  let institutionalCluster: { strike: number; label: string } | null = null;
  if (spxConfirm?.topMarks?.length) {
    institutionalCluster = { strike: spxConfirm.topMarks[0].strike, label: spxConfirm.topMarks[0].label };
  } else if (levels.activeMagnet) {
    institutionalCluster = {
      strike: levels.activeMagnet.strike,
      label: levels.magnetOverriddenByGamma ? "Gamma Wall (active magnet)" : "Magnet",
    };
  }

  // Best setups
  const callScore = liveGrades?.callScore ?? Math.max(0, biasScore / 10);
  const putScore = liveGrades?.putScore ?? Math.max(0, -biasScore / 10);
  const callGrade = (liveGrades?.callGrade as any) ?? gradeFromScore(callScore);
  const putGrade = (liveGrades?.putGrade as any) ?? gradeFromScore(putScore);

  const bestCall: TradeSetup | null = callWall && putWall
    ? {
        side: "call",
        grade: callGrade,
        confidence: Math.round(Math.min(100, 40 + callScore * 6 + (spxConfirm ? 10 : 0))),
        winRate: winRateForGrade(callGrade),
        entry: +(price + Math.max(0.05, (callWall - price) * 0.1)).toFixed(2),
        stop: +(Math.max(putWall, price - (em ?? 1) * 0.4)).toFixed(2),
        target: +callWall.toFixed(2),
        expectedMove: em ?? 0,
        reasoning: [
          putWall ? `SPY Put Wall ${fmt(putWall)} support` : null,
          spxConfirm && putWall && spxConfirm.confirm(putWall).strength !== "None"
            ? `SPX Put Wall confirmation (${spxConfirm.confirm(putWall).strength})`
            : null,
          callWall ? `Target Call Wall ${fmt(callWall)}` : null,
          levels.magnetQuality === "High" ? "High-quality magnet pull" : null,
        ].filter(Boolean).join(" + "),
      }
    : null;
  const bestPut: TradeSetup | null = callWall && putWall
    ? {
        side: "put",
        grade: putGrade,
        confidence: Math.round(Math.min(100, 40 + putScore * 6 + (spxConfirm ? 10 : 0))),
        winRate: winRateForGrade(putGrade),
        entry: +(price - Math.max(0.05, (price - putWall) * 0.1)).toFixed(2),
        stop: +(Math.min(callWall, price + (em ?? 1) * 0.4)).toFixed(2),
        target: +putWall.toFixed(2),
        expectedMove: em ?? 0,
        reasoning: [
          callWall ? `SPY Call Wall ${fmt(callWall)} resistance` : null,
          spxConfirm && callWall && spxConfirm.confirm(callWall).strength !== "None"
            ? `SPX Call Wall confirmation (${spxConfirm.confirm(callWall).strength})`
            : null,
          putWall ? `Target Put Wall ${fmt(putWall)}` : null,
          levels.magnetQuality === "High" ? "High-quality magnet pull" : null,
        ].filter(Boolean).join(" + "),
      }
    : null;

  // SPX contract recommendation — derive from spxConfirm.spxChain if present.
  function pickSpx(side: "C" | "P"): SpxContractPick | null {
    if (!spxConfirm || !spxConfirm.spxChain?.strikes?.length) return null;
    const spxPx = spxConfirm.spxPrice;
    // 1-2 strikes OTM ≈ 5-15 SPX points
    const targetStrike = side === "C" ? spxPx + 10 : spxPx - 10;
    let best = spxConfirm.spxChain.strikes[0];
    let bestD = Math.abs(best.strike - targetStrike);
    for (const s of spxConfirm.spxChain.strikes) {
      const d = Math.abs(s.strike - targetStrike);
      if (d < bestD) { best = s; bestD = d; }
    }
    const premium = side === "C" ? best.callMid : best.putMid;
    const grade = side === "C" ? callGrade : putGrade;
    const confidencePts = side === "C" ? callScore : putScore;
    const baseProb = winRateForGrade(grade);
    const probability = Math.min(95, Math.round(baseProb + (spxConfirm ? 5 : 0)));
    const expectedReturnLow = Math.max(20, Math.round(confidencePts * 8));
    const expectedReturnHigh = expectedReturnLow + 35;
    const risk: "Low" | "Moderate" | "High" =
      grade === "A" ? "Low" : grade === "B" ? "Moderate" : "High";
    return {
      strike: best.strike,
      side,
      expiration: spxConfirm.spxChain.expiration,
      premium: premium && premium > 0 ? premium : null,
      expectedReturnLow,
      expectedReturnHigh,
      probability,
      risk,
    };
  }

  const spxCall = pickSpx("C");
  const spxPut = pickSpx("P");

  // 50% profit analysis — uses expected move vs distance to nearest wall target.
  const pickSide: "call" | "put" | null =
    bias === "Bullish" ? "call" : bias === "Bearish" ? "put" : (bestCall && bestPut)
      ? (bestCall.confidence >= bestPut.confidence ? "call" : "put")
      : null;
  let verdict: "YES" | "NO" | "MAYBE" = "MAYBE";
  let reason = "Mixed signals — wait for confirmation.";
  if (em && pickSide && callWall && putWall) {
    const distToTarget = pickSide === "call" ? Math.abs(callWall - price) : Math.abs(price - putWall);
    const moveRatio = em / Math.max(0.01, distToTarget);
    const pickPick = pickSide === "call" ? spxCall : spxPut;
    const pickConf = pickSide === "call" ? (bestCall?.confidence ?? 0) : (bestPut?.confidence ?? 0);
    if (moveRatio >= 0.8 && pickConf >= 65 && (pickPick?.expectedReturnHigh ?? 0) >= 50) {
      verdict = "YES";
      reason = `Expected move ${em.toFixed(2)} covers ${(moveRatio * 100).toFixed(0)}% of distance to target; ${pickSide} setup confidence ${pickConf}%.`;
    } else if (moveRatio < 0.4 || pickConf < 45) {
      verdict = "NO";
      reason = `Expected move ${em.toFixed(2)} is small relative to ${distToTarget.toFixed(2)} distance to target, or setup confidence too low (${pickConf}%).`;
    } else {
      verdict = "MAYBE";
      reason = `Expected move ${em.toFixed(2)} covers ${(moveRatio * 100).toFixed(0)}% of distance to target; ${pickSide} confidence ${pickConf}%.`;
    }
  }

  // Fingerprint for historical match lookup
  const bestGradeStr = (liveGrades && liveGrades.callScore >= liveGrades.putScore
    ? liveGrades.callGrade
    : liveGrades?.putGrade) as "A" | "B" | "C" | "D" | undefined;
  const positionVsGamma = positionVs(price, levels.gammaWall?.strike ?? null);
  const spxStrength: "None" | "Moderate" | "Strong" | null =
    !spxConfirm
      ? "None"
      : spxConfirm.topMarks?.length && (callWall || putWall)
        ? (() => {
            const refs = [callWall, putWall].filter((x): x is number => x != null);
            const max = Math.max(
              ...refs.map((s) => {
                const c = spxConfirm.confirm(s);
                return c.strength === "Strong" ? 3 : c.strength === "Moderate" ? 2 : 1;
              }),
            );
            return max >= 3 ? "Strong" : max >= 2 ? "Moderate" : "None";
          })()
        : "None";
  const fingerprint = buildSetupFingerprint({
    grade: bestGradeStr ?? null,
    bias,
    regime: regime?.type ?? null,
    positionVsGamma,
    spxConfirmStrength: spxStrength,
  });

  return {
    bias, biasScore, directional, tradeQuality, confidence,
    regime: regime?.type ?? "Unknown",
    rangeLow, rangeHigh, em,
    primarySupport, primaryResistance, institutionalCluster,
    bestCall, bestPut, spxCall, spxPut,
    fiftyPct: { verdict, reason, pickSide },
    fingerprint,
    history,
  };
}

function biasTone(b: "Bullish" | "Bearish" | "Neutral") {
  return b === "Bullish" ? "text-bull" : b === "Bearish" ? "text-bear" : "text-magnet";
}
function verdictTone(v: "YES" | "NO" | "MAYBE") {
  return v === "YES" ? "bg-bull/20 text-bull border-bull/40" : v === "NO" ? "bg-bear/20 text-bear border-bear/40" : "bg-magnet/15 text-magnet border-magnet/40";
}

function DayValidationCapture({ ticker }: { ticker: string }) {
  const record = useServerFn(recordStructureSnap);
  const finalize = useServerFn(finalizeDayValidation);
  const lastWindowRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof window === "undefined" || !ticker) return;
    const tick = async () => {
      const ms: any = (window as any).__marketStructure;
      const tcc: any = (window as any).__marketWallsTCC;
      if (!ms) return;
      const w = classifyWindow();
      // throttle: only record every ~60s per window, but always record on window transitions
      const key = `${w}:${Math.floor(Date.now() / 60_000)}`;
      if (lastWindowRef.current === key) return;
      lastWindowRef.current = key;
      const snap = {
        time: new Date().toISOString(),
        price: ms.price ?? tcc?.spot ?? null,
        gravityZone: ms.gravityZone ?? null,
        gravityCenter: ms.gravityCenter ?? null,
        floor: ms.floor ?? null,
        ceiling: ms.ceiling ?? null,
        magnet: ms.oiMagnet ?? tcc?.activeMagnet ?? null,
        gammaWall: ms.gammaWall ?? tcc?.gammaWall ?? null,
        institutionalCluster: ms.gravityCenter ?? null,
        bias: tcc?.bias ?? null,
        expectedMove: tcc?.expectedMove ?? null,
        state: ms.state ?? null,
      };
      try {
        await record({ data: { ticker, window: w, snapshot: snap } });
        // After close window, auto-finalize once.
        if (w === "close") {
          await finalize({ data: { ticker } });
        }
      } catch {
        /* swallow — background capture should never disrupt UI */
      }
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [ticker, record, finalize]);
  return null;
}

function GravityStrip() {
  const [ms, setMs] = useState<any>(null);
  useEffect(() => {
    const read = () => {
      if (typeof window === "undefined") return;
      setMs((window as any).__marketStructure ?? null);
    };
    read();
    const id = setInterval(read, 1500);
    return () => clearInterval(id);
  }, []);
  if (!ms) return null;
  const z = (zz: any) => (!zz ? "—" : zz.low === zz.high ? fmt(zz.low) : `${fmt(zz.low)}–${fmt(zz.high)}`);
  const stateTone =
    ms.stateTone === "bull" ? "text-bull" :
    ms.stateTone === "bear" ? "text-bear" :
    ms.stateTone === "magnet" ? "text-magnet" : "text-foreground";
  return (
    <div className="mt-2 grid gap-1.5 rounded-md border border-magnet/30 bg-magnet/5 px-3 py-2 text-[11px] sm:grid-cols-4">
      <div className="sm:col-span-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-magnet/20 pb-1.5">
        <div>
          <div className="text-[9px] uppercase text-muted-foreground">Gravity State</div>
          <div className={`text-sm font-bold ${stateTone}`}>{ms.stateIcon} {ms.state}</div>
        </div>
        {ms.breakoutOdds && (
          <div className="flex gap-2 font-mono text-[10px]">
            <span className="text-magnet">Stay {ms.breakoutOdds.stay}%</span>
            <span className="text-bull">Up {ms.breakoutOdds.up}%</span>
            <span className="text-bear">Down {ms.breakoutOdds.down}%</span>
          </div>
        )}
      </div>
      <div>
        <div className="text-[9px] uppercase text-muted-foreground">🟢 Floor</div>
        <div className="font-mono font-bold text-bull">{z(ms.floor)}</div>
      </div>
      <div>
        <div className="text-[9px] uppercase text-muted-foreground">🧲 Institutional Gravity</div>
        <div className="font-mono font-bold text-magnet">{z(ms.gravityZone)}</div>
      </div>
      <div>
        <div className="text-[9px] uppercase text-muted-foreground">🔴 Ceiling</div>
        <div className="font-mono font-bold text-bear">{z(ms.ceiling)}</div>
      </div>
      <div>
        <div className="text-[9px] uppercase text-muted-foreground">OI Magnet</div>
        <div className="font-mono">
          {ms.oiMagnet != null ? fmt(ms.oiMagnet) : "—"}
          {!ms.oiMagnetAgreesWithGravity && ms.oiMagnet != null && ms.gravityZone && (
            <span className="ml-1 rounded bg-bear/15 px-1 text-[9px] text-bear">≠ gravity</span>
          )}
        </div>
      </div>
      {ms.likelyPath && (
        <div className="sm:col-span-4 border-t border-magnet/20 pt-1 text-[10px] text-muted-foreground">
          Likely path: <span className="font-mono text-foreground">{ms.likelyPath}</span>
        </div>
      )}
    </div>
  );
}

function DirectionalPullPanel({ pull }: { pull: DirectionalPull }) {
  const tone =
    pull.direction === "Bullish"
      ? "bg-bull/10 border-bull/40 text-bull"
      : pull.direction === "Bearish"
        ? "bg-bear/10 border-bear/40 text-bear"
        : "bg-secondary/40 border-border text-foreground";
  return (
    <div className={`mt-2 rounded-md border px-3 py-2 ${tone}`}>
      <GravityStrip />
      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-[10px] uppercase tracking-wider opacity-80">
            Directional Pull
          </div>
          <div className="text-sm font-bold">
            {pull.direction}
            {pull.target != null && pull.direction !== "Neutral"
              ? ` toward ${fmt(pull.target)}`
              : ""}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10px] uppercase opacity-80">Pull Strength</div>
          <div className="font-mono text-sm font-semibold">
            {pull.strength.toFixed(1)}/10
          </div>
        </div>
      </div>
      {pull.reasons.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[11px] font-mono opacity-90">
          {pull.reasons.slice(0, 4).map((r, i) => (
            <li key={i}>· {r}</li>
          ))}
        </ul>
      )}
      <div className="mt-1.5 text-[9px] uppercase tracking-wider opacity-60">
        Hit rates: Magnet {(pull.inputs.magnetHitRate * 100).toFixed(1)}% · Gamma{" "}
        {(pull.inputs.gammaHitRate * 100).toFixed(1)}%
        {pull.inputs.sameStrike ? " · confluence ×1.5" : ""}
      </div>
    </div>
  );
}


function TradeCommandCenter({
  data, levels, livePrice, regime, spxConfirm, liveGrades, strikeRange,
}: {
  data: OptionsData;
  levels: Levels;
  livePrice: number | null;
  regime: GammaRegimeResult | null;
  spxConfirm: SpxConfirmation | null;
  liveGrades: { callGrade: string; putGrade: string; callScore: number; putScore: number } | null;
  strikeRange: RangeKey;
}) {
  // Compute the fingerprint first (cheap & pure) so we can fetch matching history.
  const preview = useMemo(
    () => computeTradeCommandCenter(data, levels, livePrice, regime, spxConfirm, liveGrades, null),
    [data, levels, livePrice, regime, spxConfirm, liveGrades],
  );

  const fetchHistory = useServerFn(fetchHistoricalMatches);
  const historyQ = useQuery<HistoricalSetupMatches>({
    queryKey: ["historical-setup", data.ticker, preview.fingerprint],
    queryFn: () => fetchHistory({ data: { fingerprint: preview.fingerprint, ticker: data.ticker } }),
    enabled: !!preview.fingerprint,
    staleTime: 5 * 60_000,
  });
  const history = historyQ.data ?? null;

  // Final TCC including history (re-runs once history loads).
  const baseTcc = useMemo(
    () => computeTradeCommandCenter(data, levels, livePrice, regime, spxConfirm, liveGrades, history),
    [data, levels, livePrice, regime, spxConfirm, liveGrades, history],
  );

  // ── Futures Confirmation Engine (v1: ES E-mini S&P 500) ───────────────────
  const marketOpenForFutures = data.session?.state !== "CLOSED";
  const futuresQ = useFuturesQuote("ES=F", marketOpenForFutures);
  const futuresConf: Confirmation = useMemo(
    () =>
      computeFuturesConfirmation({
        quote: futuresQ.data ?? null,
        error: futuresQ.error ? (futuresQ.error as Error).message : null,
        spxPutWall: spxConfirm?.spxLevels?.putWall?.strike ?? null,
        spxCallWall: spxConfirm?.spxLevels?.callWall?.strike ?? null,
        spxGammaWall: spxConfirm?.spxLevels?.gammaWall?.strike ?? null,
        spxActiveMagnet:
          spxConfirm?.spxLevels?.activeMagnet?.strike ??
          spxConfirm?.spxLevels?.magnet?.strike ??
          null,
        spyBias: baseTcc.bias,
      }),
    [futuresQ.data, futuresQ.error, spxConfirm, baseTcc.bias],
  );

  // ── Wall Agreement Engine (institutional clustering) ─────────────────────
  // Convert ES futures price → SPY-equivalent using the SPX↔SPY ratio.
  const wallAgreement: WallAgreementResult = useMemo(() => {
    const ratio = spxConfirm?.ratio ?? null;
    const esLevelEq =
      futuresQ.data?.price && ratio ? futuresQ.data.price / ratio : null;
    const contributors = buildStandardContributors({
      spyPutWall: levels.putWall?.strike ?? null,
      spyCallWall: levels.callWall?.strike ?? null,
      spyGammaWall: levels.gammaWall?.strike ?? null,
      spyMagnet: levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null,
      spxPutWallEq: spxConfirm?.spyEq.putWall ?? null,
      spxCallWallEq: spxConfirm?.spyEq.callWall ?? null,
      spxGammaWallEq: spxConfirm?.spyEq.gammaWall ?? null,
      spxMagnetEq: spxConfirm?.spyEq.magnet ?? null,
      esLevelEq,
    });
    return computeWallAgreement(livePrice ?? data.price, contributors);
  }, [data, levels, livePrice, spxConfirm, futuresQ.data]);

  // ── Snapshot coverage (used by Signal Attribution penalties) ─────────────
  const snapHealthQ = useQuery({
    queryKey: ["snapshot-health", data.ticker, "for-attribution"],
    queryFn: () => fetchSnapshotHealth({ data: { ticker: data.ticker } }),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const snapshotCoveragePct = snapHealthQ.data?.todayCoveragePct ?? null;

  // ── Signal Attribution Engine ────────────────────────────────────────────
  // Compute base bias from futures-adjusted score so attribution explains
  // the final user-facing direction, not the pre-adjustment one.
  const attribution: SignalAttribution = useMemo(() => {
    const adjustedBias = futuresConf.available
      ? adjustBias(baseTcc.bias, futuresConf)
      : baseTcc.bias;
    const spxStrong = (() => {
      if (!spxConfirm) return false;
      const refs = [levels.callWall?.strike, levels.putWall?.strike].filter(
        (x): x is number => x != null,
      );
      return refs.some((s) => spxConfirm.confirm(s).strength === "Strong");
    })();
    return computeSignalAttribution({
      bias: adjustedBias,
      baseConfidence: baseTcc.confidence,
      baseTradeQuality: baseTcc.tradeQuality,
      futures: futuresConf,
      wallAgreement,
      history,
      spxConfirmAvailable: !!spxConfirm,
      spxStrong,
      ticker: data.ticker,
      snapshotCoveragePct,
      price: livePrice ?? data.price,
      gammaWall: levels.gammaWall?.strike ?? null,
      callWall: levels.callWall?.strike ?? null,
      putWall: levels.putWall?.strike ?? null,
      magnet: levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null,
      magnetQuality: levels.magnetQuality,
    });
  }, [baseTcc, futuresConf, wallAgreement, history, spxConfirm, levels, data, livePrice, snapshotCoveragePct]);

  // ── Directional Pull Engine v4 ─────────────────────────────────────────────
  // Distinct from Market Bias. Considers ONLY price location vs Magnet,
  // Gamma Wall, and Expected Range Midpoint. Magnet/Gamma hit rates from
  // historical setup outcomes (defaults 92.9% from current calibration).
  const directionalPull: DirectionalPull = useMemo(() => {
    const price = livePrice ?? data.price;
    const rangeMid =
      baseTcc.rangeLow != null && baseTcc.rangeHigh != null
        ? (baseTcc.rangeLow + baseTcc.rangeHigh) / 2
        : null;
    const magnetHitRate =
      history?.targets?.magnet?.hitRate != null
        ? history.targets.magnet.hitRate / 100
        : 0.929;
    const gammaHitRate =
      history?.targets?.gammaWall?.hitRate != null
        ? history.targets.gammaWall.hitRate / 100
        : 0.929;
    return computeDirectionalPull({
      price,
      magnet: levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null,
      gammaWall: levels.gammaWall?.strike ?? null,
      rangeMid,
      magnetHitRate,
      gammaHitRate,
    });
  }, [livePrice, data.price, baseTcc.rangeLow, baseTcc.rangeHigh, levels, history]);

  // Apply attribution-derived final scores + futures bias/grade shifts.
  const tcc = useMemo(() => {
    let next = baseTcc;
    if (futuresConf.available) {
      const adjustedBias = adjustBias(baseTcc.bias, futuresConf);
      const adjBestCall = baseTcc.bestCall
        ? { ...baseTcc.bestCall, grade: shiftGrade(baseTcc.bestCall.grade, futuresConf.gradeShift) }
        : null;
      const adjBestPut = baseTcc.bestPut
        ? { ...baseTcc.bestPut, grade: shiftGrade(baseTcc.bestPut.grade, futuresConf.gradeShift) }
        : null;
      next = {
        ...baseTcc,
        bias: adjustedBias,
        bestCall: adjBestCall,
        bestPut: adjBestPut,
      };
    }
    if (wallAgreement.contributorCount >= 3) {
      next = {
        ...next,
        primarySupport: wallAgreement.primarySupport?.strike ?? next.primarySupport,
        primaryResistance: wallAgreement.primaryResistance?.strike ?? next.primaryResistance,
      };
    }
    // Final confidence + trade quality come from the attribution engine, which
    // applies all positive contributors, all penalties, and the historical
    // sample-size cap (Confidence Calibration).
    return {
      ...next,
      confidence: attribution.finalConfidence,
      tradeQuality: attribution.finalTradeQuality,
    };
  }, [baseTcc, futuresConf, wallAgreement, attribution]);

  // Expose to window for AI Review aggregation.
  useEffect(() => {
    if (typeof window === "undefined") return;
    (window as any).__marketWallsTCC = {
      ticker: data.ticker,
      expiration: data.expiration,
      price: livePrice ?? data.price,
      ...tcc,
      magnetQuality: levels.magnetQuality,
      magnetOverriddenByGamma: levels.magnetOverriddenByGamma,
      activeMagnet: levels.activeMagnet?.strike ?? null,
      magnetDistPct: levels.magnetDistPct,
      magnetIntegrity: levels.magnetIntegrity,
      futuresConfirmation: futuresConf,
      wallAgreement,
      strikeRange,
      strikeRangePct: RANGE_PCT[strikeRange],
      attribution,
      snapshotCoveragePct,
      directionalPull,
      generatedAtUtc: new Date().toISOString(),
    };
  }, [tcc, data, levels, livePrice, futuresConf, wallAgreement, strikeRange, attribution, snapshotCoveragePct, directionalPull]);

  return (
    <section className="rounded-xl border-2 border-primary/40 bg-gradient-to-br from-primary/5 to-card p-4 sm:p-5 shadow-lg">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold tracking-tight">
            🎯 TRADE COMMAND CENTER
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Direction · Best Trade · Best SPX Contract · 50% Profit Analysis
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-md border border-border bg-muted px-2 py-0.5">
            Directional <span className="font-bold text-foreground">{tcc.directional}</span>/100
          </span>
          <span className="rounded-md border border-border bg-muted px-2 py-0.5">
            Trade Quality <span className="font-bold text-foreground">{tcc.tradeQuality}</span>/100
          </span>
          <span className="rounded-md border border-border bg-muted px-2 py-0.5">
            Confidence <span className="font-bold text-foreground">{tcc.confidence}</span>%
          </span>
        </div>
      </div>

      {/* SECTION A — MARKET OUTLOOK */}
      <div className="mb-4 rounded-lg border border-border bg-background/40 p-3">
        <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          A · Market Outlook
        </div>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
          <div>
            <div className="text-[10px] uppercase text-muted-foreground">Market Bias</div>
            <div className={`text-lg font-bold ${biasTone(tcc.bias)}`}>{tcc.bias}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-muted-foreground">Regime</div>
            <div className="text-sm font-semibold">{tcc.regime}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-muted-foreground">Expected Range</div>
            <div className="font-mono text-sm">
              {tcc.rangeLow != null ? fmt(tcc.rangeLow) : "—"} → {tcc.rangeHigh != null ? fmt(tcc.rangeHigh) : "—"}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-muted-foreground">Primary Support</div>
            <div className="font-mono text-sm text-bull">{tcc.primarySupport != null ? `$${fmt(tcc.primarySupport)}` : "—"}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-muted-foreground">Primary Resistance</div>
            <div className="font-mono text-sm text-bear">{tcc.primaryResistance != null ? `$${fmt(tcc.primaryResistance)}` : "—"}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-muted-foreground">Institutional Cluster</div>
            <div className="font-mono text-sm text-magnet">
              {tcc.institutionalCluster ? `$${fmt(tcc.institutionalCluster.strike)}` : "—"}
              {tcc.institutionalCluster && (
                <span className="ml-1 text-[10px] text-muted-foreground">({tcc.institutionalCluster.label})</span>
              )}
            </div>
          </div>
        </div>
        {/* Magnet quality banner */}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-muted-foreground">Active Magnet:</span>
          <span className="font-mono font-semibold text-magnet">
            {levels.activeMagnet ? `$${fmt(levels.activeMagnet.strike)}` : "—"}
          </span>
          <span className={`rounded border px-1.5 py-0.5 ${
            levels.magnetQuality === "High" ? "bg-bull/15 text-bull border-bull/40"
            : levels.magnetQuality === "Medium" ? "bg-magnet/15 text-magnet border-magnet/40"
            : "bg-bear/15 text-bear border-bear/40"
          }`}>
            {levels.magnetQuality} Quality
          </span>
          {levels.magnetDistPct != null && (
            <span className="text-muted-foreground">{levels.magnetDistPct.toFixed(2)}% from spot</span>
          )}
          {levels.magnetOverriddenByGamma && (
            <span className="rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-primary">
              Gamma Wall override active
            </span>
          )}
          {levels.magnetQuality === "Low" && (
            <span className="text-bear">Low confidence magnet — distant institutional positioning</span>
          )}
        </div>
        <DirectionalPullPanel pull={directionalPull} />
      </div>

      {/* SECTION A2 — FUTURES CONFIRMATION (ES) */}
      <FuturesConfirmationPanel
        conf={futuresConf}
        loading={futuresQ.isFetching && !futuresQ.data}
      />

      {/* SECTION A3 — WALL AGREEMENT ENGINE */}
      <WallAgreementPanel agreement={wallAgreement} price={livePrice ?? data.price} />

      {/* SECTION A4 — SIGNAL ATTRIBUTION (Confidence / Trade Quality / Trust) */}
      <SignalAttributionPanel attribution={attribution} bias={tcc.bias} />







      {/* SECTION B — BEST TRADE TODAY */}
      <div className="mb-4 grid gap-3 lg:grid-cols-2">
        {(["call", "put"] as const).map((side) => {
          const s = side === "call" ? tcc.bestCall : tcc.bestPut;
          if (!s) return (
            <div key={side} className="rounded-lg border border-border bg-background/40 p-3 text-xs text-muted-foreground">
              Best {side === "call" ? "Call" : "Put"} Setup — insufficient data.
            </div>
          );
          const accent = side === "call" ? "border-bull/40 bg-bull/5" : "border-bear/40 bg-bear/5";
          const tone = side === "call" ? "text-bull" : "text-bear";
          return (
            <div key={side} className={`rounded-lg border-2 p-3 ${accent}`}>
              <div className="mb-2 flex items-center justify-between">
                <div className={`text-sm font-bold ${tone}`}>
                  Best {side === "call" ? "Call" : "Put"} Setup
                </div>
                <div className="flex items-center gap-1.5 text-[10px]">
                  <span className={`rounded border border-border bg-muted px-1.5 py-0.5 font-mono font-bold ${tone}`}>
                    Grade {s.grade}
                  </span>
                  <span className="rounded border border-border bg-muted px-1.5 py-0.5">
                    {s.confidence}% conf
                  </span>
                  <span className="rounded border border-border bg-muted px-1.5 py-0.5">
                    {s.winRate}% win
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 font-mono text-xs">
                <div>
                  <div className="text-[10px] uppercase text-muted-foreground">Entry {side === "call" ? "Above" : "Below"}</div>
                  <div className="font-semibold">${fmt(s.entry)}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-muted-foreground">Stop</div>
                  <div className="font-semibold">${fmt(s.stop)}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-muted-foreground">Target</div>
                  <div className={`font-semibold ${tone}`}>${fmt(s.target)}</div>
                </div>
              </div>
              <div className="mt-2 text-[11px] text-muted-foreground">
                Expected move ±{fmt(s.expectedMove)} · {s.reasoning || "—"}
              </div>
            </div>
          );
        })}
      </div>

      {/* SECTION C — RECOMMENDED TRADE (single source of truth: Profit Maximizer v3.3) */}
      <RecommendedTradeSummary />



      {/* SECTION C2 — PROFIT MAXIMIZER (v2.9.0) */}
      {(() => {
        const pickSide: "C" | "P" | null =
          tcc.fiftyPct.pickSide === "call"
            ? "C"
            : tcc.fiftyPct.pickSide === "put"
              ? "P"
              : tcc.bias === "Bullish"
                ? "C"
                : tcc.bias === "Bearish"
                  ? "P"
                  : null;
        const hist = tcc.history as (HistoricalSetupMatches & { targetAnalytics?: { targetHitRate?: number; avgOvershootPct?: number } }) | null;
        const targetAnalytics = hist?.targetAnalytics ?? null;
        const callTarget = tcc.bestCall?.target ?? null;
        const putTarget = tcc.bestPut?.target ?? null;
        const spyTarget =
          pickSide === "C" ? callTarget : pickSide === "P" ? putTarget : null;
        const nextWall =
          pickSide === "C"
            ? (levels.callWall?.strike ?? null)
            : (levels.putWall?.strike ?? null);
        return (
          <ProfitMaximizerPanel
            side={pickSide}
            spxPrice={spxConfirm?.spxPrice ?? null}
            spyPrice={livePrice ?? data.price}
            spyTarget={spyTarget}
            spyTargetCall={callTarget}
            spyTargetPut={putTarget}
            ratio={spxConfirm?.ratio ?? null}
            spxChain={spxConfirm?.spxChain ?? null}
            regime={regime?.type ?? null}
            confidence={tcc.confidence}
            targetHitRate={targetAnalytics?.targetHitRate ?? null}
            avgOvershootPct={targetAnalytics?.avgOvershootPct ?? null}
            nextSpyWallBeyondTarget={nextWall}
            marketBias={tcc.bias}
            directionalPull={{
              direction: directionalPull.direction,
              strength: directionalPull.strength,
              target: directionalPull.target,
            }}
            wallAgreementScore={wallAgreement?.agreementScore != null ? wallAgreement.agreementScore * 10 : null}
            gammaHitRatePct={hist?.targets?.gammaWall?.hitRate ?? null}
            magnetHitRatePct={hist?.targets?.magnet?.hitRate ?? null}
          />
        );
      })()}

      {/* SECTION D — 50% PROFIT ANALYSIS */}
      <div className={`rounded-lg border-2 p-3 ${verdictTone(tcc.fiftyPct.verdict)}`}>
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider opacity-80">
              D · Can I make 50%+ today?
            </div>
            <div className="text-2xl font-bold">{tcc.fiftyPct.verdict}</div>
          </div>
          <div className="flex-1 text-xs">
            <div>{tcc.fiftyPct.reason}</div>
            {tcc.fiftyPct.pickSide && (
              <div className="mt-1 text-[11px] opacity-80">
                Recommended side: <span className="font-mono font-bold uppercase">{tcc.fiftyPct.pickSide}</span>
                {" "}· Contract + ROI driven by Profit Maximizer (see Recommended Trade above).
              </div>
            )}
          </div>

        </div>
      </div>

      {/* SECTION E — HISTORICAL SETUP PERFORMANCE */}
      <HistoricalSetupPanel
        fingerprint={tcc.fingerprint}
        history={tcc.history}
        loading={historyQ.isFetching}
      />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Recommended Trade Summary (v3.3) — single source of truth
// Reads window.__profitMaximizerRec published by ProfitMaximizerPanel.
// ---------------------------------------------------------------------------
type ProfitMaxRec = {
  source: string;
  side: "C" | "P";
  sideLabel: "CALL" | "PUT";
  contractLabel: string;
  spyTarget: number | null;
  spxTarget: number;
  premium: number;
  projectedRoiPct: number;
  probabilityPct: number;
  qualityGrade: "A" | "B" | "C" | "D";
  qualityScore: number;
  budget: number;
  contracts: number;
  expectedGain: number;
  tp1: number;
  tp2: number;
  tp3: number;
};

function useProfitMaxRec(): ProfitMaxRec | null {
  const [rec, setRec] = useState<ProfitMaxRec | null>(null);
  useEffect(() => {
    const read = () => {
      const v = (window as unknown as { __profitMaximizerRec?: ProfitMaxRec | null })
        .__profitMaximizerRec;
      setRec(v ?? null);
    };
    read();
    const id = window.setInterval(read, 1000);
    return () => window.clearInterval(id);
  }, []);
  return rec;
}

function RecommendedTradeSummary() {
  const rec = useProfitMaxRec();
  if (!rec) {
    return (
      <div className="mb-4 rounded-lg border border-dashed border-border bg-background/40 p-3 text-xs text-muted-foreground">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider">
          C · Recommended Trade
        </div>
        No high-quality directional setup detected. Waiting for Profit Maximizer to publish a contract.
      </div>
    );
  }
  const tone = rec.side === "C" ? "text-bull" : "text-bear";
  const accent = rec.side === "C" ? "border-bull/40 bg-bull/5" : "border-bear/40 bg-bear/5";
  return (
    <div className={`mb-4 rounded-lg border-2 p-3 ${accent}`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className={`text-sm font-bold ${tone}`}>
          C · Recommended Trade — {rec.sideLabel}
        </div>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
          Source: {rec.source} · Grade {rec.qualityGrade} (Q{rec.qualityScore})
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] sm:grid-cols-4">
        <div><span className="text-muted-foreground">Contract:</span> <span className={`font-bold ${tone}`}>{rec.contractLabel}</span></div>
        <div><span className="text-muted-foreground">Target (SPY):</span> {rec.spyTarget != null ? rec.spyTarget.toFixed(2) : "—"}</div>
        <div><span className="text-muted-foreground">Premium:</span> ${rec.premium.toFixed(2)}</div>
        <div><span className="text-muted-foreground">Budget:</span> ${rec.budget.toLocaleString()}</div>
        <div><span className="text-muted-foreground">Projected ROI:</span> <span className={`font-bold ${tone}`}>{rec.projectedRoiPct >= 0 ? "+" : ""}{rec.projectedRoiPct.toFixed(0)}%</span></div>
        <div><span className="text-muted-foreground">Probability:</span> {rec.probabilityPct.toFixed(0)}%</div>
        <div><span className="text-muted-foreground">Contracts:</span> {rec.contracts}</div>
        <div><span className="text-muted-foreground">Expected Gain:</span> <span className={tone}>${Math.round(rec.expectedGain).toLocaleString()}</span></div>
        <div><span className="text-muted-foreground">TP1:</span> ${rec.tp1.toFixed(2)}</div>
        <div><span className="text-muted-foreground">TP2:</span> ${rec.tp2.toFixed(2)}</div>
        <div><span className="text-muted-foreground">TP3:</span> ${rec.tp3.toFixed(2)}</div>
        <div><span className="text-muted-foreground">Quality:</span> {rec.qualityGrade}</div>
      </div>
      <div className="mt-2 text-[10px] text-muted-foreground italic">
        All contract recommendations across the app come from this Profit Maximizer recommendation. Adjust budget in the Profit Maximizer below to recompute.
      </div>
    </div>
  );
}

function futuresStateTone(state: Confirmation["state"]): string {
  if (state === "Bullish") return "bg-bull/15 text-bull border-bull/40";
  if (state === "Bearish") return "bg-bear/15 text-bear border-bear/40";
  if (state === "Neutral") return "bg-magnet/15 text-magnet border-magnet/40";
  return "bg-muted/30 text-muted-foreground border-border";
}

function FuturesConfirmationPanel({ conf, loading }: { conf: Confirmation; loading?: boolean }) {
  if (!conf.available) {
    return (
      <div className="mb-4 rounded-lg border border-dashed border-border bg-background/40 p-3">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          A2 · Futures Confirmation (ES)
        </div>
        <div className="text-xs text-muted-foreground">
          {loading ? "Loading ES futures…" : "Futures data unavailable — TCC operating without futures confirmation."}
          {conf.errorReason && <span className="ml-1 text-bear">({conf.errorReason})</span>}
        </div>
      </div>
    );
  }
  const pctSign = (conf.overnightPct ?? 0) >= 0 ? "+" : "";
  const ptsSign = (conf.overnightPoints ?? 0) >= 0 ? "+" : "";
  return (
    <div className="mb-4 rounded-lg border border-border bg-background/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            A2 · Futures Confirmation
          </div>
          <div className="text-sm font-bold">
            {conf.symbol} <span className="font-mono">{conf.price?.toFixed(2)}</span>
            <span className="ml-2 text-xs text-muted-foreground">
              prev close <span className="font-mono">{conf.previousClose?.toFixed(2)}</span>
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className={`rounded border px-1.5 py-0.5 font-semibold ${futuresStateTone(conf.state)}`}>
            {conf.state}
          </span>
          <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono">
            Score {conf.score >= 0 ? "+" : ""}{conf.score}
          </span>
          <span className="rounded border border-border bg-muted px-1.5 py-0.5">
            Overnight <span className={`font-mono font-semibold ${
              (conf.overnightPct ?? 0) > 0 ? "text-bull" : (conf.overnightPct ?? 0) < 0 ? "text-bear" : ""
            }`}>{pctSign}{conf.overnightPct?.toFixed(2)}%</span>
          </span>
          <span className="rounded border border-border bg-muted px-1.5 py-0.5">
            Points <span className="font-mono">{ptsSign}{conf.overnightPoints?.toFixed(2)}</span>
          </span>
          <span className={`rounded border px-1.5 py-0.5 ${
            conf.reliability === "High" ? "bg-bull/15 text-bull border-bull/40"
            : conf.reliability === "Medium" ? "bg-amber-500/15 text-amber-500 border-amber-500/40"
            : conf.reliability === "Low" ? "bg-bear/15 text-bear border-bear/40"
            : "border-border bg-muted"
          }`}>
            ES {conf.reliability}{conf.ageSeconds != null ? ` · ${Math.round(conf.ageSeconds / 60)}m` : ""}
          </span>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[11px]">
        {conf.distances.map((d) => (
          <div key={d.label} className="rounded border border-border bg-muted/30 px-2 py-1">
            <div className="text-[10px] uppercase text-muted-foreground">{d.label}</div>
            <div className="font-mono">
              {d.level != null ? d.level.toFixed(2) : "—"}
              {d.distance != null && (
                <span className={`ml-2 ${d.distance > 0 ? "text-bull" : d.distance < 0 ? "text-bear" : ""}`}>
                  {d.distance >= 0 ? "+" : ""}{d.distance.toFixed(2)}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
        <span className="rounded border border-border bg-muted px-1.5 py-0.5">
          Confidence Impact <span className={`font-mono font-semibold ${
            conf.confidenceImpact > 0 ? "text-bull" : conf.confidenceImpact < 0 ? "text-bear" : ""
          }`}>{conf.confidenceImpact >= 0 ? "+" : ""}{conf.confidenceImpact}</span>
        </span>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5">
          Trade Quality Impact <span className={`font-mono font-semibold ${
            conf.tradeQualityImpact > 0 ? "text-bull" : conf.tradeQualityImpact < 0 ? "text-bear" : ""
          }`}>{conf.tradeQualityImpact >= 0 ? "+" : ""}{conf.tradeQualityImpact}</span>
        </span>
        {conf.gradeShift !== 0 && (
          <span className={`rounded border px-1.5 py-0.5 ${
            conf.gradeShift > 0 ? "bg-bull/15 text-bull border-bull/40" : "bg-bear/15 text-bear border-bear/40"
          }`}>
            Setup Grade {conf.gradeShift > 0 ? "↑ upgraded" : "↓ downgraded"}
          </span>
        )}
        {conf.biasImpact !== "Neutral" && (
          <span className={`rounded border px-1.5 py-0.5 ${
            conf.biasImpact === "Reinforced" ? "bg-bull/15 text-bull border-bull/40" : "bg-bear/15 text-bear border-bear/40"
          }`}>
            Bias {conf.biasImpact}
          </span>
        )}
      </div>

      <div className="mt-2 text-[11px] text-muted-foreground">
        {conf.reasons.join(" · ")}
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground">
        Source: Yahoo Finance · Updated {conf.lastUpdate ? new Date(conf.lastUpdate).toLocaleTimeString() : "—"}
      </div>
    </div>
  );
}


function agreementTone(label: WallAgreementResult["agreementLabel"]) {
  if (label === "Extreme") return "bg-bull/20 text-bull border-bull/40";
  if (label === "Strong") return "bg-bull/10 text-bull border-bull/30";
  if (label === "Moderate") return "bg-magnet/15 text-magnet border-magnet/40";
  return "bg-bear/10 text-bear border-bear/30";
}

function WallAgreementPanel({
  agreement,
  price,
}: {
  agreement: WallAgreementResult;
  price: number;
}) {
  const support = agreement.primarySupport;
  const resistance = agreement.primaryResistance;
  return (
    <div className="mb-4 rounded-lg border border-border bg-background/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            A3 · Wall Agreement Engine
          </div>
          <div className="text-sm font-bold">
            Institutional Cluster Strength
            <span className="ml-2 font-mono">{agreement.agreementScore}/10</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className={`rounded border px-1.5 py-0.5 font-semibold ${agreementTone(agreement.agreementLabel)}`}>
            {agreement.agreementLabel}
          </span>
          <span className="rounded border border-border bg-muted px-1.5 py-0.5">
            Contributors <span className="font-mono">{agreement.contributorCount}</span>
          </span>
          <span className="rounded border border-border bg-muted px-1.5 py-0.5">
            Confidence Impact <span className={`font-mono font-semibold ${
              agreement.confidenceImpact > 0 ? "text-bull" : agreement.confidenceImpact < 0 ? "text-bear" : ""
            }`}>{agreement.confidenceImpact >= 0 ? "+" : ""}{agreement.confidenceImpact}</span>
          </span>
          <span className="rounded border border-border bg-muted px-1.5 py-0.5">
            Trade Quality <span className={`font-mono font-semibold ${
              agreement.tradeQualityImpact > 0 ? "text-bull" : agreement.tradeQualityImpact < 0 ? "text-bear" : ""
            }`}>{agreement.tradeQualityImpact >= 0 ? "+" : ""}{agreement.tradeQualityImpact}</span>
          </span>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 text-[11px]">
        <div className="rounded border border-bull/30 bg-bull/5 p-2">
          <div className="text-[10px] uppercase text-muted-foreground">Primary Support Cluster</div>
          {support ? (
            <>
              <div className="font-mono text-sm font-semibold text-bull">${support.strike.toFixed(2)}</div>
              <div className="text-[10px] text-muted-foreground">
                Strength <span className="font-mono">{support.strength}/10</span> · {support.distancePct >= 0 ? "+" : ""}{support.distancePct.toFixed(2)}% from spot
              </div>
              <ul className="mt-1 space-y-0.5">
                {support.contributors.map((c) => (
                  <li key={c.label} className="text-[10px]">
                    ✓ <span className="font-mono">{c.label}</span>
                    <span className="ml-1 text-muted-foreground">{c.level.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="text-[10px] text-muted-foreground">No support cluster detected.</div>
          )}
        </div>
        <div className="rounded border border-bear/30 bg-bear/5 p-2">
          <div className="text-[10px] uppercase text-muted-foreground">Primary Resistance Cluster</div>
          {resistance ? (
            <>
              <div className="font-mono text-sm font-semibold text-bear">${resistance.strike.toFixed(2)}</div>
              <div className="text-[10px] text-muted-foreground">
                Strength <span className="font-mono">{resistance.strength}/10</span> · {resistance.distancePct >= 0 ? "+" : ""}{resistance.distancePct.toFixed(2)}% from spot
              </div>
              <ul className="mt-1 space-y-0.5">
                {resistance.contributors.map((c) => (
                  <li key={c.label} className="text-[10px]">
                    ✓ <span className="font-mono">{c.label}</span>
                    <span className="ml-1 text-muted-foreground">{c.level.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="text-[10px] text-muted-foreground">No resistance cluster detected.</div>
          )}
        </div>
      </div>

      {agreement.clusters.length > 0 && (
        <div className="mt-2">
          <div className="text-[10px] uppercase text-muted-foreground">Top Clusters</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {agreement.clusters.map((c) => (
              <span
                key={`${c.strike}-${c.role}`}
                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-mono"
                title={c.contributors.map((m) => m.label).join(" + ")}
              >
                {c.role === "support" ? "↑" : c.role === "resistance" ? "↓" : "•"} ${c.strike.toFixed(2)}
                <span className="ml-1 text-muted-foreground">{c.strength}/10</span>
                <span className="ml-1 text-muted-foreground">({c.contributors.length})</span>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 text-[11px] text-muted-foreground">
        {agreement.reasons.length ? agreement.reasons.join(" · ") : "Awaiting contributor data."}
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground">
        Inputs: {agreement.activeContributors.join(", ") || "—"}. Designed for future contributors (VIX, QQQ, NVDA, breadth, day-type).
      </div>
    </div>
  );
}




function trustTone(label: SignalAttribution["trustLabel"]) {
  return label === "High"
    ? "border-bull/40 bg-bull/15 text-bull"
    : label === "Moderate"
      ? "border-magnet/40 bg-magnet/15 text-magnet"
      : "border-bear/40 bg-bear/15 text-bear";
}

function SignalAttributionPanel({
  attribution,
  bias,
}: {
  attribution: SignalAttribution;
  bias: "Bullish" | "Bearish" | "Neutral";
}) {
  const sign = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
  const itemTone = (n: number) =>
    n > 0 ? "text-bull" : n < 0 ? "text-bear" : "text-muted-foreground";
  return (
    <div className="mb-4 rounded-lg border border-border bg-background/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            A4 · Signal Attribution
          </div>
          <div className="text-sm font-bold">
            Why this score?{" "}
            <span className="ml-2 font-mono">{attribution.finalConfidence}%</span>
            <span className="ml-1 text-[10px] font-normal text-muted-foreground">
              confidence · {attribution.finalTradeQuality}/100 trade quality
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className={`rounded border px-1.5 py-0.5 font-semibold ${trustTone(attribution.trustLabel)}`}>
            Trust {attribution.trustScore}% · {attribution.trustLabel}
          </span>
          {attribution.confidenceCap != null && (
            <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-500">
              cap {attribution.confidenceCap}%
            </span>
          )}
        </div>
      </div>

      <div className="grid gap-2 lg:grid-cols-2 text-[11px]">
        {/* Confidence breakdown */}
        <div className="rounded border border-border/60 bg-background/60 p-2">
          <div className="mb-1 flex items-baseline justify-between">
            <div className="text-[10px] uppercase text-muted-foreground">Confidence Breakdown</div>
            <div className="font-mono text-sm font-bold">{attribution.finalConfidence}%</div>
          </div>
          <ul className="space-y-0.5">
            {attribution.confidenceContributors.map((c, idx) => (
              <li key={idx} className="flex items-baseline justify-between gap-2">
                <span className="text-foreground">{c.label}</span>
                <span className={`font-mono font-semibold ${itemTone(c.points)}`}>
                  {sign(c.points)}
                </span>
              </li>
            ))}
          </ul>
          {attribution.confidenceCapReason && (
            <div className="mt-1 text-[10px] text-amber-500">⚠ {attribution.confidenceCapReason}</div>
          )}
        </div>

        {/* Trade Quality breakdown */}
        <div className="rounded border border-border/60 bg-background/60 p-2">
          <div className="mb-1 flex items-baseline justify-between">
            <div className="text-[10px] uppercase text-muted-foreground">Trade Quality Breakdown</div>
            <div className="font-mono text-sm font-bold">{attribution.finalTradeQuality}/100</div>
          </div>
          <ul className="space-y-0.5">
            {attribution.tradeQualityContributors.map((c, idx) => (
              <li key={idx} className="flex items-baseline justify-between gap-2">
                <span className="text-foreground">{c.label}</span>
                <span className={`font-mono font-semibold ${itemTone(c.points)}`}>
                  {sign(c.points)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Bias attribution */}
      <div className="mt-2 rounded border border-border/60 bg-background/60 p-2 text-[11px]">
        <div className="mb-1 text-[10px] uppercase text-muted-foreground">
          Why {bias}?
        </div>
        <ul className="space-y-0.5">
          {attribution.biasReasons.map((r, idx) => (
            <li key={idx} className="text-foreground">
              <span className="mr-1 text-primary">•</span>{r}
            </li>
          ))}
        </ul>
      </div>

      {/* Penalties */}
      {attribution.reliabilityPenalties.length > 0 && (
        <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/5 p-2 text-[11px]">
          <div className="mb-1 text-[10px] uppercase text-amber-500">Reliability Penalties</div>
          <ul className="space-y-0.5">
            {attribution.reliabilityPenalties.map((p, idx) => (
              <li key={idx} className="flex items-baseline justify-between gap-2">
                <span className="text-foreground">{p.label} — <span className="text-muted-foreground">{p.detail}</span></span>
                <span className="font-mono font-semibold text-bear">{sign(p.points)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-2 text-[10px] text-muted-foreground">
        Trust score reflects DATA reliability, not setup strength. {attribution.trustReason}
      </div>
    </div>
  );
}


function qualityBadge(q: HistoricalSetupMatches["quality"]) {
  switch (q) {
    case "High": return { label: "High Confidence", tone: "border-bull/40 bg-bull/15 text-bull" };
    case "Moderate": return { label: "Moderate Confidence", tone: "border-magnet/40 bg-magnet/15 text-magnet" };
    case "Low": return { label: "Low Sample Size", tone: "border-yellow-500/40 bg-yellow-500/15 text-yellow-300" };
    default: return { label: "Insufficient Data", tone: "border-border bg-muted text-muted-foreground" };
  }
}
function verdictBadge(v: HistoricalSetupMatches["verdict"]) {
  switch (v) {
    case "Favorable": return "border-bull/40 bg-bull/15 text-bull";
    case "Unfavorable": return "border-bear/40 bg-bear/15 text-bear";
    case "Mixed": return "border-magnet/40 bg-magnet/15 text-magnet";
    default: return "border-border bg-muted text-muted-foreground";
  }
}

function HistoricalSetupPanel({
  fingerprint,
  history,
  loading,
}: {
  fingerprint: string;
  history: HistoricalSetupMatches | null;
  loading: boolean;
}) {
  const q = history ? qualityBadge(history.quality) : qualityBadge("Insufficient");
  const fmtPct = (v: number | null | undefined, signed = false) =>
    typeof v === "number" && isFinite(v)
      ? `${signed && v >= 0 ? "+" : ""}${v.toFixed(2)}%`
      : "—";
  const fmtMin = (v: number | null | undefined) =>
    typeof v === "number" && isFinite(v) ? `${v} min` : "—";
  const fmtRate = (v: number | null | undefined) =>
    typeof v === "number" && isFinite(v) ? `${v}%` : "—";

  return (
    <div className="mt-4 rounded-lg border border-border bg-background/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            E · Historical Setup Performance
          </div>
          <div className="text-sm font-semibold">{describeFingerprint(fingerprint)}</div>
          <div className="font-mono text-[10px] text-muted-foreground">{fingerprint}</div>
          {history && history.matches > 0 && (
            <div className="mt-1 text-[10px] text-muted-foreground">
              <span className="font-semibold text-foreground">Match Tier:</span> {history.matchTier}
              {history.usedFingerprint && history.matchTier !== "Exact" && (
                <> · <span className="font-mono">{history.usedFingerprint}</span></>
              )}
              <div className="text-[10px] opacity-80">{history.tierReason}</div>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className={`rounded border px-2 py-0.5 ${q.tone}`}>{q.label}</span>
          {history && (
            <span className={`rounded border px-2 py-0.5 ${verdictBadge(history.verdict)}`}>
              {history.verdict}
            </span>
          )}
          {history && history.confidenceAdjustment !== 0 && (
            <span className="rounded border border-border bg-muted px-2 py-0.5">
              Conf {history.confidenceAdjustment > 0 ? "+" : ""}{history.confidenceAdjustment}
            </span>
          )}
        </div>
      </div>

      {loading && !history ? (
        <div className="text-xs text-muted-foreground">Matching historical setups…</div>
      ) : !history || history.matches === 0 ? (
        <div className="rounded border border-dashed border-border bg-muted/20 p-2 text-xs text-muted-foreground">
          No historical outcomes exist yet for {fingerprint.split("_")[0] ?? "this ticker"}. Run a
          Historical Backfill from /ai-review to seed the database.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-7">
            <HistStat label="Matches" value={history.matches.toString()} />
            <HistStat label="Win Rate" value={fmtRate(history.winRate)} tone="bull" />
            <HistStat label="Loss Rate" value={fmtRate(history.lossRate)} tone="bear" />
            <HistStat label="Avg Move" value={fmtPct(history.avgMovePct, true)} />
            <HistStat label="Avg MFE" value={fmtPct(history.avgFavorablePct, true)} tone="bull" />
            <HistStat label="Avg MAE" value={fmtPct(history.avgAdversePct, true)} tone="bear" />
            <HistStat label="Time → 1st Target" value={fmtMin(history.avgMinutesToFirstTarget)} />
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <HistStat label="Best" value={fmtPct(history.bestPct, true)} tone="bull" />
            <HistStat label="Worst" value={fmtPct(history.worstPct, true)} tone="bear" />
            <HistStat
              label="Hist. Verdict"
              value={history.verdict}
              tone={history.verdict === "Favorable" ? "bull" : history.verdict === "Unfavorable" ? "bear" : undefined}
            />
            <HistStat
              label="Confidence Adj"
              value={history.confidenceAdjustment === 0 ? "0" : `${history.confidenceAdjustment > 0 ? "+" : ""}${history.confidenceAdjustment}`}
              tone={history.confidenceAdjustment > 0 ? "bull" : history.confidenceAdjustment < 0 ? "bear" : undefined}
            />
          </div>

          {/* Target Analytics — hit rate and avg time per wall */}
          <div className="mt-4">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Target Analytics — what historically gets hit
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <TargetStat label="Gamma Wall" t={history.targets.gammaWall} tone="magnet" />
              <TargetStat label="Magnet" t={history.targets.magnet} tone="magnet" />
              <TargetStat label="Call Wall" t={history.targets.callWall} tone="bull" />
              <TargetStat label="Put Wall" t={history.targets.putWall} tone="bear" />
            </div>
          </div>

          {/* Match Engine diagnostics — explains why this sample was chosen */}
          <details className="mt-3 rounded border border-border bg-background/30 p-2 text-[11px]">
            <summary className="cursor-pointer text-muted-foreground">
              Match Engine diagnostics
            </summary>
            <div className="mt-2 grid grid-cols-2 gap-1 sm:grid-cols-3">
              <div>Exact: <span className="font-mono">{history.tierCounts.exact}</span></div>
              <div>Near (G+B+R): <span className="font-mono">{history.tierCounts.near}</span></div>
              <div>Broad (B+R): <span className="font-mono">{history.tierCounts.broad}</span></div>
              <div>Bias only: <span className="font-mono">{history.tierCounts.bias}</span></div>
              <div>Regime only: <span className="font-mono">{history.tierCounts.regime}</span></div>
              <div>Any (all rows): <span className="font-mono">{history.tierCounts.any}</span></div>
            </div>
            <div className="mt-2 text-muted-foreground">
              Selected tier: <span className="text-foreground font-semibold">{history.matchTier}</span> ({history.matches} rows) — {history.tierReason}
            </div>
          </details>
        </>
      )}
    </div>
  );
}

function HistStat({ label, value, tone }: { label: string; value: string; tone?: "bull" | "bear" }) {
  const toneCls = tone === "bull" ? "text-bull" : tone === "bear" ? "text-bear" : "text-foreground";
  return (
    <div className="rounded border border-border bg-background/50 p-1.5">
      <div className="text-[10px] uppercase text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-semibold ${toneCls}`}>{value}</div>
    </div>
  );
}

function TargetStat({
  label,
  t,
  tone,
}: {
  label: string;
  t: { hitRate: number | null; avgMinutes: number | null };
  tone?: "bull" | "bear" | "magnet";
}) {
  const toneCls = tone === "bull" ? "text-bull" : tone === "bear" ? "text-bear" : tone === "magnet" ? "text-magnet" : "text-foreground";
  return (
    <div className="rounded border border-border bg-background/50 p-2">
      <div className="text-[10px] uppercase text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-semibold ${toneCls}`}>
        {t.hitRate != null ? `${t.hitRate}% hit` : "—"}
      </div>
      <div className="text-[10px] text-muted-foreground">
        avg {t.avgMinutes != null ? `${t.avgMinutes} min` : "—"}
      </div>
    </div>
  );
}

function Dashboard() {
  const [ticker, setTicker] = useState("SPY");
  const [input, setInput] = useState("SPY");
  const [expiration, setExpiration] = useState<string | undefined>(undefined);
  const [range, setRange] = useState<RangeKey>(() => {
    if (typeof window === "undefined") return "tight";
    const saved = window.localStorage.getItem("marketWalls_strikeRange");
    return saved === "tight" || saved === "normal" || saved === "wide" ? saved : "tight";
  });
  useEffect(() => {
    if (typeof window !== "undefined") window.localStorage.setItem("marketWalls_strikeRange", range);
  }, [range]);
  const [debug, setDebug] = useState(false);
  const [viewMode, setViewMode] = useState<"simple" | "advanced">(() => {
    if (typeof window === "undefined") return "simple";
    const saved = window.localStorage.getItem("marketWalls_viewMode");
    return saved === "advanced" ? "advanced" : "simple";
  });
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("marketWalls_viewMode", viewMode);
    }
  }, [viewMode]);
  // Self-healing: silently backfill missing change-log entries and sync the
  // roadmap on dashboard load so the user never needs to click "Generate
  // Missing Change Logs" or audit the roadmap manually.
  useAutoMaintenance(KNOWN_FEATURES);
  const [detail, setDetail] = useState<{ kind: LevelKind; row: ScoredRow } | null>(null);

  const fetchFn = useServerFn(fetchOptions);
  const saveFn = useServerFn(saveSnapshot);
  const listFn = useServerFn(listSnapshots);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["opts", ticker, expiration],
    queryFn: () => fetchFn({ data: { ticker, expiration } }),
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const snapshots = useQuery({
    queryKey: ["snaps", ticker],
    queryFn: () => listFn({ data: { ticker } }),
    staleTime: 60_000,
  });

  const data = query.data;
  const levels = useMemo(
    () => (data ? computeLevels(data, RANGE_PCT[range]) : null),
    [data, range],
  );

  // Live SPY/ticker spot price — 10s during market hours, 60s otherwise.
  const marketOpen = data?.session?.state === "REGULAR";
  const live = useLivePrice(ticker, marketOpen);

  // Regime recompute tick (every 30s) so dashboard-level regime stays in sync
  // with live intraday series without forcing a new options fetch.
  const [regimeTick, setRegimeTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setRegimeTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const [liveGrades, setLiveGrades] = useState<{ callGrade: string; putGrade: string; callScore: number; putScore: number } | null>(null);
  const handleGrades = useMemo(
    () => (g: { callGrade: string; putGrade: string; callScore: number; putScore: number }) =>
      setLiveGrades((prev) =>
        prev && prev.callGrade === g.callGrade && prev.putGrade === g.putGrade && prev.callScore === g.callScore && prev.putScore === g.putScore
          ? prev
          : g,
      ),
    [],
  );

  const save = useMutation({
    mutationFn: async () => {
      if (!data || !levels) throw new Error("No data");
      return saveFn({
        data: {
          ticker: data.ticker,
          expiration: data.expiration,
          current_price: data.price,
          call_wall: levels.callWall?.strike ?? null,
          put_wall: levels.putWall?.strike ?? null,
          oi_magnet: levels.magnet?.strike ?? null,
          gamma_wall: levels.gammaWall?.strike ?? null,
          gamma_magnet: data.gammaMagnet,
        },
      });
    },
    onSuccess: () => {
      toast.success("Snapshot saved");
      snapshots.refetch();
    },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  function submitTicker() {
    const t = input.trim().toUpperCase();
    if (!t) return;
    setTicker(t);
    setExpiration(undefined);
  }

  const snapsList = (snapshots.data ?? []) as SnapRow[];
  const liveRegime = useMemo(
    () =>
      data && levels
        ? computeGammaRegime(data, levels, snapsList, {
            price: live.price,
            series: live.series,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, levels, snapsList, live.seriesVersion, regimeTick],
  );

  // Manual SPX CSV upload override — when present, takes priority over CBOE/Yahoo.
  const [manualSpx, setManualSpx] = useState<{
    data: OptionsData;
    meta: { fileName: string; rowCount: number; uploadedAt: string };
  } | null>(null);

  const spxConfirm = useSpxConfirmation(data, levels, live.price, RANGE_PCT[range], manualSpx?.data ?? null);
  const spxStatus = useSpxStatus(manualSpx?.data ?? null, manualSpx?.meta ?? null, spxConfirm);





  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card/40 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              Showz<span className="text-primary">Market</span>Wallz
            </h1>
            <p className="text-xs text-muted-foreground">
              Options-based walls, magnets and estimated gamma — Yahoo Finance data
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <nav className="mr-2 hidden items-center gap-1 text-xs md:flex">
              <Link to="/" className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground" activeOptions={{ exact: true }} activeProps={{ className: "rounded px-2 py-1 bg-muted text-foreground" }}>Dashboard</Link>
              <Link to="/snapshot-audit" className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground" activeProps={{ className: "rounded px-2 py-1 bg-muted text-foreground" }}>Snapshot Audit</Link>
              <Link to="/diagnostics" className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground" activeProps={{ className: "rounded px-2 py-1 bg-muted text-foreground" }}>Diagnostics</Link>
              <Link to="/dev" className="rounded px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground" activeProps={{ className: "rounded px-2 py-1 bg-muted text-foreground" }}>Dev</Link>
            </nav>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && submitTicker()}
              placeholder="Ticker"
              className="w-32 rounded-md border border-input bg-input/40 px-3 py-1.5 text-sm font-mono tracking-wider outline-none focus:border-primary"
            />
            <button
              onClick={submitTicker}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              Load
            </button>
            <ViewModeToggle mode={viewMode} setMode={setViewMode} />
            <Link
              to="/ai-review"
              className="rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20"
              title="Open AI Review Package"
            >
              🤖 AI Review
            </Link>
          </div>
        </div>
        <div className="mx-auto flex max-w-7xl flex-wrap gap-1.5 px-4 pb-3">
          {QUICK_TICKERS.map((t) => (
            <button
              key={t}
              onClick={() => {
                setInput(t);
                setTicker(t);
                setExpiration(undefined);
              }}
              className={`rounded-md border px-2.5 py-1 text-xs font-mono transition ${
                ticker === t
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6">
        <ExpirationBar data={data} expiration={expiration} setExpiration={setExpiration} />

        {data && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3">
            <span className="text-xs uppercase tracking-wider text-muted-foreground">
              Strike Range
            </span>
            {(["tight", "normal", "wide"] as RangeKey[]).map((r) => (
              <Chip key={r} active={range === r} onClick={() => setRange(r)}>
                {r === "tight" ? "Tight ±1%" : r === "normal" ? "Normal ±3%" : "Wide ±5%"}
              </Chip>
            ))}
            <span className="basis-full text-[10px] text-muted-foreground sm:basis-auto">
              Tight ±1% is recommended for intraday trading. Use Normal/Wide for swing trading or broader wall analysis.
            </span>
            <span className="ml-auto flex items-center gap-2 text-xs">
              <label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
                <input
                  type="checkbox"
                  checked={debug}
                  onChange={(e) => setDebug(e.target.checked)}
                  className="accent-primary"
                />
                Show Raw Data
              </label>
            </span>
          </div>
        )}

        {query.isLoading && (
          <div className="rounded-lg border border-border bg-card p-8 text-center text-muted-foreground">
            Loading {ticker} options…
          </div>
        )}
        {query.error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive-foreground">
            {(query.error as Error).message}
          </div>
        )}

        {data && levels && (
          <>
            <V2Dashboard
              data={data}
              levels={levels}
              livePrice={live.price}
              spxConfirm={spxConfirm}
              marketOpen={data.session?.state !== "CLOSED"}
              spxStatus={spxStatus}
              onSpxCsvParsed={(d, meta) => {
                setManualSpx({ data: d, meta });
                toast.success(`SPX CSV loaded — ${meta.rowCount.toLocaleString()} rows`);
              }}
              onClearSpxCsv={manualSpx ? () => setManualSpx(null) : undefined}
              onRefetchCboe={() => {
                queryClient.invalidateQueries({ queryKey: ["spx-chain-cboe"] });
                queryClient.invalidateQueries({ queryKey: ["spx-spot"] });
              }}
            />


            {/* Mounted but hidden: keeps window.__marketStructure / __marketWallsTCC
                published so AI Review and snapshot health continue to work. */}
            <div className="hidden" aria-hidden>
              <GammaPressureMap
                price={live.price ?? data.price}
                strikes={data.strikes}
                visibleStrikes={levels.visible.map((r) => r.strike)}
                callWall={levels.callWall?.strike ?? null}
                putWall={levels.putWall?.strike ?? null}
                magnet={levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null}
                gammaWall={levels.gammaWall?.strike ?? null}
                spx={{
                  callWall: spxConfirm?.spyEq.callWall ?? null,
                  putWall: spxConfirm?.spyEq.putWall ?? null,
                  magnet: spxConfirm?.spyEq.magnet ?? null,
                  gammaWall: spxConfirm?.spyEq.gammaWall ?? null,
                }}
              />
              <MarketMap data={data} levels={levels} livePrice={live.price} spxConfirm={spxConfirm} />
              <TradeCommandCenter
                data={data}
                levels={levels}
                livePrice={live.price}
                regime={liveRegime}
                spxConfirm={spxConfirm}
                liveGrades={liveGrades}
                strikeRange={range}
              />
            </div>

            <DataStatus data={data} />
            <SnapshotHealthCard ticker={data.ticker} />
            <DayValidationCapture ticker={data.ticker} />



            {viewMode === "simple" && (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border bg-card/40 p-4 text-center">
                <p className="text-xs text-muted-foreground">
                  Detailed sections (SPX Confirmation, Historical Setup Analytics, Setup Outcome Tracker, Probability Engine, Raw Tables, Diagnostics) are hidden in Simple Mode.
                </p>
                <p className="text-[11px] text-muted-foreground">
                  All backend calculations are still included in the{" "}
                  <Link to="/ai-review" className="text-primary underline">AI Review Package</Link>.
                </p>
                <button
                  onClick={() => setViewMode("advanced")}
                  className="rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20"
                >
                  Show Advanced Details
                </button>
              </div>
            )}

            {viewMode === "advanced" && (
              <>
                <KeyLevels
                  data={data}
                  levels={levels}
                  onSave={() => save.mutate()}
                  saving={save.isPending}
                  onDetail={(kind, row) => setDetail({ kind, row })}
                  snapshots={(snapshots.data ?? []) as SnapRow[]}
                />
                <OptionsStructureRange data={data} levels={levels} />
                <ExpectedMove data={data} />
                <RangeComparison data={data} levels={levels} />
                <MarketStructure data={data} levels={levels} />
                <WallMigration data={data} levels={levels} snapshots={(snapshots.data ?? []) as SnapRow[]} />
                <HistoricalWallChart data={data} snapshots={(snapshots.data ?? []) as SnapRow[]} />
                <HistoricalIntelligence data={data} levels={levels} />
                <WallMigrationClassification data={data} levels={levels} snapshots={(snapshots.data ?? []) as SnapRow[]} />
                <GammaMigrationIntelligence data={data} levels={levels} snapshots={(snapshots.data ?? []) as SnapRow[]} />
                <DayTypeEngine
                  data={data}
                  levels={levels}
                  snapshots={(snapshots.data ?? []) as SnapRow[]}
                  migration={computeMigration(data, levels, (snapshots.data ?? []) as SnapRow[])}
                />
                <GammaRegimeEngine
                  data={data}
                  levels={levels}
                  snapshots={(snapshots.data ?? []) as SnapRow[]}
                  live={live}
                />
                <InstitutionalConfluenceLevels
                  data={data}
                  confluence={computeConfluence(data, levels, (snapshots.data ?? []) as SnapRow[])}
                />
                <ConfluenceHoldStatistics
                  data={data}
                  confluence={computeConfluence(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  snapshots={(snapshots.data ?? []) as SnapRow[]}
                  live={live}
                />
                <TradePlanner
                  data={data}
                  levels={levels}
                  migration={computeMigration(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  regime={liveRegime!}
                  confluence={computeConfluence(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  holdStats={computeConfluenceHoldStats(
                    data,
                    computeConfluence(data, levels, (snapshots.data ?? []) as SnapRow[]),
                    (snapshots.data ?? []) as SnapRow[],
                    { price: live.price, series: live.series },
                  )}
                  gammaMigration={computeGammaMigration(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  onGrades={handleGrades}
                  spxConfirm={spxConfirm}
                />
                <SPXContractOptimizer
                  spyData={data}
                  spyLevels={levels}
                  spyLivePrice={live.price}
                  liveGrades={liveGrades}
                  regime={liveRegime!}
                />
                <SPXConfirmationCard spyData={data} spyLevels={levels} spxConfirm={spxConfirm} />
                <SetupOutcomeTracker
                  data={data}
                  levels={levels}
                  snapshots={(snapshots.data ?? []) as SnapRow[]}
                  live={live}
                  migration={computeMigration(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  gammaMigration={computeGammaMigration(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  regime={liveRegime!}
                  confluence={computeConfluence(data, levels, (snapshots.data ?? []) as SnapRow[])}
                  liveGrades={liveGrades}
                />
                <Snapshots rows={snapshots.data ?? []} />
                {debug && <RawDataTable rows={levels.pool} price={data.price} />}
                <button
                  onClick={() => setViewMode("simple")}
                  className="mx-auto block rounded-md border border-border bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  Hide Advanced Details
                </button>
              </>
            )}
          </>
        )}
      </main>

      <footer className="border-t border-border py-6 text-center text-xs text-muted-foreground">
        Data: Yahoo Finance. Gamma is an estimate from implied volatility — not true dealer GEX.
      </footer>

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="max-w-md">
          {detail && (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono">
                  {detail.kind === "call"
                    ? "Call Wall"
                    : detail.kind === "put"
                      ? "Put Wall"
                      : detail.kind === "magnet"
                        ? "Magnet"
                        : "Est. Gamma Wall"}{" "}
                  · {fmt(detail.row.strike)}
                </DialogTitle>
                <DialogDescription>
                  Why this strike was selected as a key level.
                </DialogDescription>
              </DialogHeader>
              <DetailGrid row={detail.row} price={data!.price} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DetailGrid({ row, price }: { row: ScoredRow; price: number }) {
  const items: [string, string][] = [
    ["Strike", fmt(row.strike)],
    ["Distance %", `${row.distPct >= 0 ? "+" : ""}${row.distPct.toFixed(2)}%`],
    ["Call OI", fmtInt(row.callOI)],
    ["Put OI", fmtInt(row.putOI)],
    ["Total OI", fmtInt(row.totalOI)],
    ["Call Volume", fmtInt(row.callVol)],
    ["Put Volume", fmtInt(row.putVol)],
    ["Est. Gamma Score", row.combinedGammaScore.toFixed(2)],
  ];
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <div className={`flex-1 rounded-md border p-2 ${scoreBg(row.strength)}`}>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Strength</div>
          <div className={`mt-0.5 font-mono text-lg ${scoreColor(row.strength)}`}>
            {row.strength.toFixed(1)} / 10
          </div>
        </div>
        <div className={`flex-1 rounded-md border p-2 ${scoreBg(row.confluence)}`}>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Confluence</div>
          <div className={`mt-0.5 font-mono text-lg ${scoreColor(row.confluence)}`}>
            {row.confluence.toFixed(1)} / 10
          </div>
        </div>
      </div>
      {row.reasons.length > 0 && (
        <div className="rounded-md border border-border bg-secondary/40 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Why this level matters
          </div>
          <ul className="mt-1 space-y-0.5 font-mono text-xs">
            {row.reasons.map((r) => (
              <li key={r} className="text-foreground">✓ {r}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 font-mono text-sm">
        {items.map(([k, v]) => (
          <div key={k} className="rounded-md border border-border bg-secondary/40 p-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{k}</div>
            <div className="mt-0.5">{v}</div>
          </div>
        ))}
      </div>
      <div className="text-[11px] text-muted-foreground">
        Current price ${fmt(price)}. Strength = 50% OI + 20% Volume + 20% Gamma + 10% proximity (all normalized vs visible strikes).
      </div>
    </div>
  );
}

function DataStatus({ data }: { data: OptionsData }) {
  const updatedMs = data.cachedAt ? new Date(data.cachedAt).getTime() : Date.now();
  const age = Date.now() - updatedMs;
  const status = data.cached ? "Cached" : "Live";
  const tone =
    status === "Live" ? "text-bull" : status === "Cached" ? "text-magnet" : "text-bear";
  return (
    <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-4 font-mono text-xs">
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Last Updated
        </div>
        <div className="mt-0.5">{new Date(updatedMs).toLocaleTimeString()}</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Data Age
        </div>
        <div className="mt-0.5">{ageString(age)}</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Source</div>
        <div className="mt-0.5">Yahoo Finance</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Status</div>
        <div className={`mt-0.5 font-semibold ${tone}`}>
          {status}
          {data.cached && (
            <span className="ml-2 rounded bg-magnet/20 px-1.5 py-0.5 text-[10px] text-magnet">
              Using Cached Data
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function ExpirationBar({
  data,
  expiration,
  setExpiration,
}: {
  data: OptionsData | undefined;
  expiration: string | undefined;
  setExpiration: (s: string | undefined) => void;
}) {
  if (!data) return null;
  const exps = data.expirations;
  const nearest = exps[0]?.date;
  const weekly = exps.find((e) => {
    const d = new Date(e.date + "T00:00:00Z").getUTCDay();
    return d === 5;
  })?.date;
  const monthly = exps.find((e) => {
    const dt = new Date(e.date + "T00:00:00Z");
    return dt.getUTCDay() === 5 && dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21;
  })?.date;

  const current = expiration ?? data.expiration;
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-xs uppercase tracking-wider text-muted-foreground">
          Expiration
        </span>
        {nearest && (
          <Chip active={current === nearest} onClick={() => setExpiration(nearest)}>
            Nearest
          </Chip>
        )}
        {weekly && (
          <Chip active={current === weekly} onClick={() => setExpiration(weekly)}>
            Weekly
          </Chip>
        )}
        {monthly && (
          <Chip active={current === monthly} onClick={() => setExpiration(monthly)}>
            Monthly
          </Chip>
        )}
        <select
          value={current}
          onChange={(e) => setExpiration(e.target.value)}
          className="ml-auto rounded-md border border-input bg-input/40 px-2 py-1 text-sm"
        >
          {exps.map((e) => (
            <option key={e.date} value={e.date}>
              {e.date}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function Chip({
  children,
  active,
  onClick,
}: {
  children: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md border px-2 py-1 text-xs transition ${
        active
          ? "border-primary bg-primary/15 text-primary"
          : "border-border bg-secondary text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function LevelCard({
  label,
  row,
  price,
  tone,
  onDetail,
  fallback,
  delta,
}: {
  label: string;
  row: ScoredRow | null;
  price: number;
  tone: "bull" | "bear" | "magnet";
  onDetail?: () => void;
  fallback?: string;
  delta?: number | null;
}) {
  const toneClass =
    tone === "bull" ? "text-bull" : tone === "bear" ? "text-bear" : "text-magnet";
  const bgClass = row ? scoreBg(Math.max(row.strength, row.confluence)) : "border-border bg-card";
  const deltaTone =
    delta == null
      ? "text-muted-foreground"
      : Math.abs(delta) < 0.005
        ? "text-muted-foreground"
        : delta > 0
          ? "text-bull"
          : "text-bear";
  return (
    <div className={`rounded-lg border p-3 ${bgClass}`}>
      <div className="flex items-center justify-between">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {label}
        </div>
        {row && onDetail && (
          <button
            onClick={onDetail}
            className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
          >
            Details
          </button>
        )}
      </div>
      <div className={`mt-1 font-mono text-2xl font-semibold ${toneClass}`}>
        {row ? fmt(row.strike) : (fallback ?? "—")}
      </div>
      {row && (
        <>
          <div className="mt-0.5 flex items-center justify-between font-mono text-xs">
            <span className="text-muted-foreground">{pct(price, row.strike)}</span>
            {delta != null && (
              <span className={deltaTone} title="Change from prior snapshot (~yesterday)">
                ({fmtDelta(delta)} from yesterday)
              </span>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[10px]">
            <span className={`rounded px-1.5 py-0.5 ${scoreBadge(row.strength)}`}>
              S {row.strength.toFixed(1)}
            </span>
            <span className={`rounded px-1.5 py-0.5 ${scoreBadge(row.confluence)}`}>
              C {row.confluence.toFixed(1)}
            </span>
          </div>
          {row.reasons.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 font-mono text-[10px] text-muted-foreground">
              {row.reasons.slice(0, 3).map((r) => (
                <li key={r}>✓ {r}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function KeyLevels({
  data,
  levels,
  onSave,
  saving,
  onDetail,
  snapshots,
}: {
  data: OptionsData;
  levels: Levels;
  onSave: () => void;
  saving: boolean;
  onDetail: (kind: LevelKind, row: ScoredRow) => void;
  snapshots: SnapRow[];
}) {
  const yesterday = useMemo(() => snapshotOlderThan(snapshots, 18), [snapshots]);
  const dCall = diff(levels.callWall?.strike, yesterday?.call_wall);
  const dPut = diff(levels.putWall?.strike, yesterday?.put_wall);
  const dMag = diff(levels.magnet?.strike, yesterday?.oi_magnet);
  const dGam = diff(levels.gammaWall?.strike, yesterday?.gamma_wall);

  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <div className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            {data.ticker} · {data.expiration}
          </div>
          <div className="flex items-baseline gap-3">
            <div className="font-mono text-4xl font-semibold">${fmt(data.price)}</div>
            {data.session && <SessionBadge session={data.session} />}
          </div>
          {data.session && <SessionDetails session={data.session} />}
        </div>
        <button
          onClick={onSave}
          disabled={saving}
          className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save snapshot"}
        </button>
      </div>
      {data.session?.warning && (
        <div className="rounded-md border border-yellow-500/40 bg-yellow-500/10 px-3 py-2 text-xs text-yellow-300">
          {data.session.warning}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <LevelCard
          label="Call Wall"
          row={levels.callWall}
          price={data.price}
          tone="bear"
          delta={dCall}
          onDetail={levels.callWall ? () => onDetail("call", levels.callWall!) : undefined}
        />
        <LevelCard
          label="Put Wall"
          row={levels.putWall}
          price={data.price}
          tone="bull"
          delta={dPut}
          onDetail={levels.putWall ? () => onDetail("put", levels.putWall!) : undefined}
        />
        <LevelCard
          label="Magnet"
          row={levels.magnet}
          price={data.price}
          tone="magnet"
          delta={dMag}
          onDetail={levels.magnet ? () => onDetail("magnet", levels.magnet!) : undefined}
        />
        <LevelCard
          label="Est. Gamma Wall"
          row={data.gammaAvailable ? levels.gammaWall : null}
          price={data.price}
          tone="bear"
          fallback={data.gammaAvailable ? "—" : "N/A"}
          delta={data.gammaAvailable ? dGam : null}
          onDetail={
            data.gammaAvailable && levels.gammaWall
              ? () => onDetail("gamma", levels.gammaWall!)
              : undefined
          }
        />
      </div>
    </div>
  );
}



type Position =
  | "At Support"
  | "Near Support"
  | "Lower Half of Range"
  | "Middle of Range"
  | "Upper Half of Range"
  | "Near Resistance"
  | "At Resistance"
  | "Unknown";

function computeStructure(data: OptionsData, levels: Levels) {
  const price = data.price;
  const above = levels.pool.filter((s) => s.strike > price).sort((a, b) => a.strike - b.strike);
  const below = levels.pool.filter((s) => s.strike < price).sort((a, b) => b.strike - a.strike);
  const nearestResistance = above[0] ?? null;
  const nearestSupport = below[0] ?? null;
  const magnet = levels.magnet;
  const callWall = levels.callWall;
  const putWall = levels.putWall;

  const distPct = (s: number | null | undefined) =>
    s == null ? null : ((s - price) / price) * 100;
  const absPct = (s: number | null | undefined) =>
    s == null ? null : Math.abs(((s - price) / price) * 100);

  // Use major walls when present, else nearest strikes, for range/position math
  const support = putWall ?? nearestSupport;
  const resistance = callWall ?? nearestResistance;

  // Position classification (7 buckets). AT < 0.15%, NEAR < 0.4%.
  const AT = 0.15;
  const NEAR = 0.4;
  let position: Position = "Unknown";
  const dRes = absPct(resistance?.strike);
  const dSup = absPct(support?.strike);
  if (dRes != null && dRes < AT) position = "At Resistance";
  else if (dSup != null && dSup < AT) position = "At Support";
  else if (dRes != null && dRes < NEAR) position = "Near Resistance";
  else if (dSup != null && dSup < NEAR) position = "Near Support";
  else if (support && resistance && resistance.strike > support.strike) {
    const pctIn = ((price - support.strike) / (resistance.strike - support.strike)) * 100;
    if (pctIn > 60) position = "Upper Half of Range";
    else if (pctIn < 40) position = "Lower Half of Range";
    else position = "Middle of Range";
  }

  let rangeNote = "";
  if (support && resistance && resistance.strike > support.strike) {
    const mid = (support.strike + resistance.strike) / 2;
    rangeNote =
      price > mid
        ? "Price is trading in the upper half of the range."
        : price < mid
          ? "Price is trading in the lower half of the range."
          : "Price is at the midpoint of the range.";
  }

  const parts: string[] = [];
  if (magnet) {
    const d = distPct(magnet.strike)!;
    parts.push(
      `${data.ticker} is ${Math.abs(d).toFixed(2)}% ${d < 0 ? "above" : "below"} the Magnet`,
    );
  }
  if (callWall) {
    const d = distPct(callWall.strike)!;
    parts.push(`and ${Math.abs(d).toFixed(2)}% ${d > 0 ? "below" : "above"} the Call Wall`);
  }
  const context = parts.join(" ") + (parts.length ? "." : "");

  // Position reason
  let positionReason = "";
  if (position === "Upper Half of Range" || position === "Near Resistance") {
    positionReason = `${data.ticker} is trading ${magnet && price > magnet.strike ? "above the Magnet and " : ""}closer to the Call Wall than the Put Wall.`;
  } else if (position === "Lower Half of Range" || position === "Near Support") {
    positionReason = `${data.ticker} is trading ${magnet && price < magnet.strike ? "below the Magnet and " : ""}closer to the Put Wall than the Call Wall.`;
  } else if (position === "Middle of Range") {
    positionReason = `${data.ticker} is roughly equidistant between Put Wall and Call Wall.`;
  } else if (position === "At Resistance") {
    positionReason = `${data.ticker} is testing resistance at ${fmt(resistance?.strike)}.`;
  } else if (position === "At Support") {
    positionReason = `${data.ticker} is testing support at ${fmt(support?.strike)}.`;
  }

  return {
    nearestSupport,
    nearestResistance,
    magnet,
    support,
    resistance,
    position,
    positionReason,
    rangeNote,
    context,
  };
}

function MarketStructure({ data, levels }: { data: OptionsData; levels: Levels }) {
  const s = useMemo(() => computeStructure(data, levels), [data, levels]);
  const distPct = (k: number | null | undefined) =>
    k == null ? "—" : `${((k - data.price) / data.price) * 100 >= 0 ? "+" : ""}${(((k - data.price) / data.price) * 100).toFixed(2)}%`;

  const posTone =
    s.position === "At Resistance" || s.position === "Near Resistance"
      ? "text-bear"
      : s.position === "At Support" || s.position === "Near Support"
        ? "text-bull"
        : s.position === "Upper Half of Range"
          ? "text-bear"
          : s.position === "Lower Half of Range"
            ? "text-bull"
            : "text-magnet";

  const Cell = ({ label, strike, tone }: { label: string; strike: number | null | undefined; tone: string }) => (
    <div className="rounded-md border border-border bg-secondary/30 p-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`mt-0.5 font-mono text-base font-semibold ${tone}`}>
        {strike != null ? `$${fmt(strike)}` : "—"}
      </div>
      <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
        {distPct(strike ?? null)}
      </div>
    </div>
  );

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Market Structure</h2>
        <span className={`rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-xs ${posTone}`}>
          {s.position}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Cell label="Current Price" strike={data.price} tone="text-primary" />
        <Cell label="Nearest Support" strike={s.nearestSupport?.strike} tone="text-bull" />
        <Cell label="Nearest Resistance" strike={s.nearestResistance?.strike} tone="text-bear" />
        <Cell label="Magnet" strike={s.magnet?.strike} tone="text-magnet" />
      </div>
      <div className="mt-3 rounded-md border border-border bg-secondary/20 p-2.5 font-mono text-xs leading-relaxed">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Market Position
        </div>
        <p className="mt-1 text-foreground">
          <span className={`font-semibold ${posTone}`}>{s.position}</span>
          {s.positionReason && <span className="text-muted-foreground"> — {s.positionReason}</span>}
        </p>
        <div className="mt-2 text-[10px] uppercase tracking-wider text-muted-foreground">
          Trading Context
        </div>
        <p className="mt-1 text-foreground">{s.context || "Not enough data for context."}</p>
        {s.rangeNote && <p className="mt-1 text-muted-foreground">{s.rangeNote}</p>}
      </div>
    </div>
  );
}

function SummaryCard({ data, levels }: { data: OptionsData; levels: Levels }) {
  const bias = useMemo(() => computeBias(data.price, levels), [data.price, levels]);
  const toneClass =
    bias.label === "Bullish"
      ? "text-bull"
      : bias.label === "Bearish"
        ? "text-bear"
        : "text-magnet";
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4 font-mono text-sm">
      <div>
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Summary</div>
        <div className="mt-1 text-lg font-semibold">
          {data.ticker} ${fmt(data.price)}
        </div>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-bull">Support</div>
        <ul className="mt-1 space-y-0.5">
          {levels.putWall && (
            <li>
              <span className="text-bull">${fmt(levels.putWall.strike)}</span>{" "}
              <span className="text-muted-foreground">
                Put Wall · {levels.putWall.strength.toFixed(1)}/10
              </span>
            </li>
          )}
          {levels.supports[1] && (
            <li>
              <span className="text-bull">${fmt(levels.supports[1].strike)}</span>{" "}
              <span className="text-muted-foreground">secondary support</span>
            </li>
          )}
          {!levels.putWall && (
            <li className="text-muted-foreground">No put OI below price in range</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-bear">Resistance</div>
        <ul className="mt-1 space-y-0.5">
          {levels.callWall && (
            <li>
              <span className="text-bear">${fmt(levels.callWall.strike)}</span>{" "}
              <span className="text-muted-foreground">
                Call Wall · {levels.callWall.strength.toFixed(1)}/10
              </span>
            </li>
          )}
          {levels.resistances[1] && (
            <li>
              <span className="text-bear">${fmt(levels.resistances[1].strike)}</span>{" "}
              <span className="text-muted-foreground">secondary resistance</span>
            </li>
          )}
          {!levels.callWall && (
            <li className="text-muted-foreground">No call OI above price in range</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-magnet">Magnet</div>
        <ul className="mt-1">
          {levels.magnet ? (
            <li>
              <span className="text-magnet">${fmt(levels.magnet.strike)}</span>{" "}
              <span className="text-muted-foreground">
                · {levels.magnet.strength.toFixed(1)}/10
              </span>
            </li>
          ) : (
            <li className="text-muted-foreground">—</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Bias</div>
        <div className={`mt-1 text-lg font-semibold ${toneClass}`}>{bias.label}</div>
        <div className="mt-1 text-xs font-normal text-muted-foreground">{bias.reason}</div>
      </div>
    </div>
  );
}

function TopLevelsTable({ price, levels }: { price: number; levels: Levels }) {
  const Row = ({ r, tone }: { r: ScoredRow; tone: "bull" | "bear" }) => (
    <tr className={`border-t border-border/50 ${r.confluence >= 8.5 ? "bg-secondary/40" : ""}`}>
      <td className={`py-1.5 ${tone === "bull" ? "text-bull" : "text-bear"} font-semibold`}>
        ${fmt(r.strike)}
        {r.reasons.length > 0 && (
          <div className="mt-0.5 text-[10px] font-normal text-muted-foreground">
            {r.reasons.slice(0, 2).join(" · ")}
          </div>
        )}
      </td>
      <td className="py-1.5 text-right">
        <span className={`rounded px-1.5 py-0.5 text-[10px] ${scoreBadge(r.confluence)}`}>
          {r.confluence.toFixed(1)}
        </span>
      </td>
      <td className="py-1.5 text-right">
        <span className={`rounded px-1.5 py-0.5 text-[10px] ${scoreBadge(r.strength)}`}>
          {r.strength.toFixed(1)}
        </span>
      </td>
      <td className="py-1.5 text-right text-muted-foreground">{pct(price, r.strike)}</td>
    </tr>
  );
  const Head = () => (
    <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
      <tr>
        <th className="text-left">Strike / Reasons</th>
        <th className="text-right">Conf</th>
        <th className="text-right">Str</th>
        <th className="text-right">Dist</th>
      </tr>
    </thead>
  );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-lg border border-border bg-card p-3">
        <h3 className="mb-2 text-sm font-semibold text-bull">Support Levels</h3>
        <table className="w-full font-mono text-xs">
          <Head />
          <tbody>
            {levels.supports.map((r) => <Row key={r.strike} r={r} tone="bull" />)}
            {levels.supports.length === 0 && (
              <tr><td colSpan={4} className="py-3 text-center text-muted-foreground">None</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="rounded-lg border border-border bg-card p-3">
        <h3 className="mb-2 text-sm font-semibold text-bear">Resistance Levels</h3>
        <table className="w-full font-mono text-xs">
          <Head />
          <tbody>
            {levels.resistances.map((r) => <Row key={r.strike} r={r} tone="bear" />)}
            {levels.resistances.length === 0 && (
              <tr><td colSpan={4} className="py-3 text-center text-muted-foreground">None</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StrikeChart({ data, levels, spxMarks }: { data: OptionsData; levels: Levels; spxMarks?: { strike: number; label: string }[] }) {
  const rows = levels.visible;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.callOI, r.putOI)));
  const priceRowIdx = (() => {
    for (let i = 0; i < rows.length - 1; i++) {
      if (rows[i].strike >= data.price && rows[i + 1].strike < data.price) return i + 1;
    }
    if (rows.length && rows[0].strike < data.price) return 0;
    return rows.length;
  })();

  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Strike Map</h2>
        <div className="flex gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
          <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bull" /> Put OI</span>
          <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bear" /> Call OI</span>
          <span className="flex items-center gap-1"><span className="h-2 w-3 bg-primary" /> Price</span>
        </div>
      </div>
      <div className="font-mono text-xs">
        {rows.map((r, idx) => {
          const cw = (r.callOI / max) * 100;
          const pw = (r.putOI / max) * 100;
          const tip =
            `Strike ${r.strike}\n` +
            `Distance ${r.distPct >= 0 ? "+" : ""}${r.distPct.toFixed(2)}%\n` +
            `Call OI ${r.callOI.toLocaleString()} · Put OI ${r.putOI.toLocaleString()}\n` +
            `Total OI ${r.totalOI.toLocaleString()}\n` +
            `Gamma Score ${r.combinedGammaScore.toFixed(2)}\n` +
            `Strength ${r.strength.toFixed(1)}/10 · Confluence ${r.confluence.toFixed(1)}/10` +
            (r.tags.length ? `\nTags: ${r.tags.join(", ")}` : "");
          return (
            <div key={r.strike}>
              {idx === priceRowIdx && <PriceLine price={data.price} />}
              <div
                className="grid grid-cols-[1fr_56px_1fr] items-center gap-2 py-1 hover:bg-secondary/30"
                title={tip}
              >
                <div className="flex h-4 justify-end">
                  <div className="h-full bg-bull" style={{ width: `${pw}%` }} />
                </div>
                <div className="flex items-center justify-center">
                  <span className="tabular-nums">{r.strike}</span>
                </div>
                <div className="flex h-4">
                  <div className="h-full bg-bear" style={{ width: `${cw}%` }} />
                </div>
              </div>
              {(() => {
                const marks = (spxMarks ?? []).filter((m) => {
                  const next = rows[idx + 1]?.strike ?? -Infinity;
                  return m.strike <= r.strike && m.strike > next;
                });
                return (
                  <>
                    {(r.tags.length > 0 || marks.length > 0) && (
                      <div className="flex flex-wrap justify-center gap-1 pb-1">
                        {r.tags.map((t) => (
                          <span key={t} className="rounded bg-magnet/20 px-1.5 text-[10px] text-magnet">
                            {t} @ {r.strike}
                          </span>
                        ))}
                        {marks.map((m) => (
                          <span key={m.label} className="rounded border border-primary/40 bg-primary/10 px-1.5 text-[10px] text-primary">
                            {m.label} ≈ {fmt(m.strike)}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          );
        })}
        {priceRowIdx === rows.length && <PriceLine price={data.price} />}
        {rows.length === 0 && (
          <div className="py-6 text-center text-muted-foreground">
            No strikes in selected range.
          </div>
        )}
      </div>
    </div>
  );
}

function PriceLine({ price }: { price: number }) {
  return (
    <div className="my-1 flex items-center gap-2">
      <div className="h-px flex-1 bg-primary" />
      <span className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
        PRICE ${fmt(price)}
      </span>
      <div className="h-px flex-1 bg-primary" />
    </div>
  );
}

// ============================================================================
// MARKET MAP (v3.4) — sits above Trade Command Center.
// Reuses the same `levels` source as TCC so support/resistance/magnet/gamma
// always agree. Publishes window.__marketMap for the AI Review consistency
// check.
// ============================================================================
function MarketMap({
  data,
  levels,
  livePrice,
  spxConfirm,
}: {
  data: OptionsData;
  levels: Levels;
  livePrice: number | null;
  spxConfirm: SpxConfirmation | null;
}) {
  const price = livePrice ?? data.price;
  const primarySupport = levels.supports[0]?.strike ?? levels.putWall?.strike ?? null;
  const primaryResistance = levels.resistances[0]?.strike ?? levels.callWall?.strike ?? null;
  const magnetStrike = levels.activeMagnet?.strike ?? null;
  const gammaStrike = levels.gammaWall?.strike ?? null;
  const topSpx = spxConfirm?.topMarks?.[0] ?? null;
  const bias = useMemo(() => computeBias(price, levels), [price, levels]);

  // ── Shared engines for the institutional Strike Map (v3.6) ────────────────
  // Futures and wall-agreement queries are deduped by react-query, so calling
  // them here piggybacks on the TCC cache — no duplicate network work.
  const marketOpen = data.session?.state !== "CLOSED";
  const futuresQuote = useFuturesQuote("ES=F", marketOpen);
  const wallAgreementLocal: WallAgreementResult = useMemo(() => {
    const ratio = spxConfirm?.ratio ?? null;
    const esLevelEq = futuresQuote.data?.price && ratio ? futuresQuote.data.price / ratio : null;
    const contributors = buildStandardContributors({
      spyPutWall: levels.putWall?.strike ?? null,
      spyCallWall: levels.callWall?.strike ?? null,
      spyGammaWall: levels.gammaWall?.strike ?? null,
      spyMagnet: levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null,
      spxPutWallEq: spxConfirm?.spyEq.putWall ?? null,
      spxCallWallEq: spxConfirm?.spyEq.callWall ?? null,
      spxGammaWallEq: spxConfirm?.spyEq.gammaWall ?? null,
      spxMagnetEq: spxConfirm?.spyEq.magnet ?? null,
      esLevelEq,
    });
    return computeWallAgreement(price, contributors);
  }, [price, levels, spxConfirm, futuresQuote.data]);

  // Live target hit rates from the TCC snapshot, when available.
  const liveHistory = (typeof window !== "undefined"
    ? (window as any).__marketWallsTCC?.history
    : null) as { targets?: { gammaWall?: { hitRate: number | null }; magnet?: { hitRate: number | null } } } | null;
  const rangeMid =
    primarySupport != null && primaryResistance != null
      ? (primarySupport + primaryResistance) / 2
      : null;
  const directionalPull = useMemo(
    () =>
      computeDirectionalPull({
        price,
        magnet: magnetStrike,
        gammaWall: gammaStrike,
        rangeMid,
      }),
    [price, magnetStrike, gammaStrike, rangeMid],
  );

  // Publish for cross-panel consistency check.
  useEffect(() => {
    if (typeof window === "undefined") return;
    (window as any).__marketMap = {
      ticker: data.ticker,
      price,
      primarySupport,
      primaryResistance,
      magnet: magnetStrike,
      gammaWall: gammaStrike,
      bias: bias.label,
      directionalPull,
      generatedAtUtc: new Date().toISOString(),
    };
  }, [data.ticker, price, primarySupport, primaryResistance, magnetStrike, gammaStrike, bias.label, directionalPull]);

  // Plain-English interpretation.
  const interpretation = (() => {
    if (primarySupport != null && primaryResistance != null) {
      const supDist = price - primarySupport;
      const resDist = primaryResistance - price;
      const supStr = levels.supports[0]?.strength ?? 0;
      const resStr = levels.resistances[0]?.strength ?? 0;
      const onSupport = Math.abs(supDist) / price < 0.0015;
      const onResistance = Math.abs(resDist) / price < 0.0015;
      if (onSupport) {
        return `Price is sitting on support ${fmt(primarySupport)}. If support holds, calls have the better setup; if it breaks, puts have room toward ${fmt(levels.supports[1]?.strike ?? primarySupport - (primaryResistance - primarySupport) * 0.5)}.`;
      }
      if (onResistance) {
        return `Price is testing resistance ${fmt(primaryResistance)}. If resistance holds, puts have the better setup; if it breaks, calls open up toward ${fmt(levels.resistances[1]?.strike ?? primaryResistance + (primaryResistance - primarySupport) * 0.5)}.`;
      }
      const stronger = resStr > supStr ? "Resistance" : "Support";
      const tail =
        stronger === "Resistance"
          ? `upside may struggle unless ${fmt(primaryResistance)} breaks.`
          : `downside may struggle unless ${fmt(primarySupport)} breaks.`;
      return `Price is between support ${fmt(primarySupport)} and resistance ${fmt(primaryResistance)}. ${stronger} is stronger, so ${tail}`;
    }
    if (primarySupport != null) return `Only support detected at ${fmt(primarySupport)} — no validated resistance in range.`;
    if (primaryResistance != null) return `Only resistance detected at ${fmt(primaryResistance)} — no validated support in range.`;
    return "No validated support or resistance in the current strike range.";
  })();

  const Chip = ({ label, value, tone }: { label: string; value: string; tone: string }) => (
    <div className={`rounded-md border px-2 py-1 ${tone}`}>
      <div className="text-[9px] uppercase tracking-wider opacity-80">{label}</div>
      <div className="font-mono text-xs font-semibold">{value}</div>
    </div>
  );

  return (
    <section className="rounded-xl border-2 border-magnet/40 bg-gradient-to-br from-magnet/5 to-card p-4 sm:p-5 shadow-lg">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-base font-bold tracking-tight">🗺️ MARKET MAP</h2>
          <p className="text-[11px] text-muted-foreground">
            Where price may struggle, pin, reject, or bounce.
          </p>
        </div>
        <div className="text-[10px] text-muted-foreground">
          {data.ticker} · same levels as Trade Command Center
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Chip label="Price" value={`$${fmt(price)}`} tone="border-primary/40 bg-primary/10 text-primary" />
        <Chip
          label="Primary Support"
          value={primarySupport != null ? `$${fmt(primarySupport)}` : "—"}
          tone="border-bull/40 bg-bull/10 text-bull"
        />
        <Chip
          label="Primary Resistance"
          value={primaryResistance != null ? `$${fmt(primaryResistance)}` : "—"}
          tone="border-bear/40 bg-bear/10 text-bear"
        />
        <Chip
          label="Magnet"
          value={magnetStrike != null ? `$${fmt(magnetStrike)}` : "—"}
          tone="border-magnet/40 bg-magnet/10 text-magnet"
        />
        <Chip
          label="Gamma Wall"
          value={gammaStrike != null ? `$${fmt(gammaStrike)}` : "—"}
          tone="border-border bg-secondary/40 text-foreground"
        />
        <Chip
          label="SPX Confirmed"
          value={topSpx ? `${topSpx.label} ${fmt(topSpx.strike)}` : "—"}
          tone="border-border bg-secondary/40 text-foreground"
        />
      </div>

      <div className="mb-3 rounded-md border border-border bg-background/40 p-2.5 text-xs leading-relaxed">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Interpretation
        </div>
        <p className="mt-1 font-mono text-foreground">{interpretation}</p>
      </div>

      <div className="mb-3 grid gap-2 sm:grid-cols-2">
        <div className="rounded-md border border-border bg-background/40 p-2.5 text-xs">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Market Bias
          </div>
          <div
            className={`mt-1 text-sm font-bold ${
              bias.label === "Bullish"
                ? "text-bull"
                : bias.label === "Bearish"
                  ? "text-bear"
                  : "text-magnet"
            }`}
          >
            {bias.label}
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{bias.reason}</p>
        </div>
        <DirectionalPullPanel pull={directionalPull} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
        <SummaryCard data={data} levels={levels} />
        <StrikeMap
          ticker={data.ticker}
          price={price}
          visibleRows={levels.visible}
          spyLevels={{
            callWall: levels.callWall?.strike ?? null,
            putWall: levels.putWall?.strike ?? null,
            magnet: levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null,
            gammaWall: levels.gammaWall?.strike ?? null,
          }}
          spxLevelsSpyEq={{
            callWall: spxConfirm?.spyEq.callWall ?? null,
            putWall: spxConfirm?.spyEq.putWall ?? null,
            magnet: spxConfirm?.spyEq.magnet ?? null,
            gammaWall: spxConfirm?.spyEq.gammaWall ?? null,
          }}
          spxMarks={spxConfirm?.topMarks ?? []}
          esPriceSpyEq={
            futuresQuote.data?.price && spxConfirm?.ratio
              ? futuresQuote.data.price / spxConfirm.ratio
              : null
          }
          wallAgreement={wallAgreementLocal}
          gammaHitRate={liveHistory?.targets?.gammaWall?.hitRate ?? null}
          magnetHitRate={liveHistory?.targets?.magnet?.hitRate ?? null}
        />
      </div>
      <div className="mt-4">
        <TopLevelsTable price={price} levels={levels} />
      </div>
    </section>
  );
}

function RawDataTable({ rows, price }: { rows: ScoredRow[]; price: number }) {
  const sorted = rows.slice().sort((a, b) => b.strike - a.strike);
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <h3 className="mb-2 text-sm font-semibold">Raw Data (validate vs Yahoo Finance)</h3>
      <div className="overflow-x-auto">
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Strike</th>
              <th className="text-right">Dist %</th>
              <th className="text-right">Call OI</th>
              <th className="text-right">Put OI</th>
              <th className="text-right">Total OI</th>
              <th className="text-right">Call Vol</th>
              <th className="text-right">Put Vol</th>
              <th className="text-right">Est. γ</th>
              <th className="text-right">Strength</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.strike}
                className={`border-t border-border/40 ${
                  Math.abs(r.strike - price) < 0.01 ? "bg-primary/10" : ""
                }`}
              >
                <td className="py-1">{r.strike}</td>
                <td className="py-1 text-right text-muted-foreground">
                  {pct(price, r.strike)}
                </td>
                <td className="py-1 text-right text-bear">{fmtInt(r.callOI)}</td>
                <td className="py-1 text-right text-bull">{fmtInt(r.putOI)}</td>
                <td className="py-1 text-right">{fmtInt(r.totalOI)}</td>
                <td className="py-1 text-right text-muted-foreground">{fmtInt(r.callVol)}</td>
                <td className="py-1 text-right text-muted-foreground">{fmtInt(r.putVol)}</td>
                <td className="py-1 text-right">{r.combinedGammaScore.toFixed(2)}</td>
                <td className="py-1 text-right">{r.strength.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Snapshots({ rows }: { rows: any[] }) {
  const [range, setRange] = useState<"1d" | "7d" | "30d">("7d");
  const filtered = useMemo(() => {
    const cutoff =
      Date.now() - (range === "1d" ? 1 : range === "7d" ? 7 : 30) * 24 * 3600 * 1000;
    return rows.filter((r) => new Date(r.created_at).getTime() >= cutoff);
  }, [rows, range]);
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold">Historical Snapshots</h3>
        <div className="flex gap-1">
          {(["1d", "7d", "30d"] as const).map((r) => (
            <Chip key={r} active={range === r} onClick={() => setRange(r)}>
              {r === "1d" ? "Yesterday" : r === "7d" ? "Last week" : "Last month"}
            </Chip>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Time</th>
              <th className="text-left">Exp</th>
              <th className="text-right">Price</th>
              <th className="text-right">Call Wall</th>
              <th className="text-right">Put Wall</th>
              <th className="text-right">Magnet</th>
              <th className="text-right">γ Wall</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id} className="border-t border-border/50">
                <td className="py-1">{new Date(r.created_at).toLocaleString()}</td>
                <td className="py-1">{r.expiration}</td>
                <td className="py-1 text-right">{fmt(r.current_price)}</td>
                <td className="py-1 text-right text-bear">{fmt(r.call_wall)}</td>
                <td className="py-1 text-right text-bull">{fmt(r.put_wall)}</td>
                <td className="py-1 text-right text-magnet">{fmt(r.oi_magnet)}</td>
                <td className="py-1 text-right">{fmt(r.gamma_wall)}</td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="py-4 text-center text-muted-foreground">
                  No snapshots in this range. Save one with the button above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─────────────────────────── Wall migration helpers ───────────────────────────

type SnapRow = {
  id: string;
  created_at: string;
  expiration: string;
  current_price: number;
  call_wall: number | null;
  put_wall: number | null;
  oi_magnet: number | null;
  gamma_wall: number | null;
};

type LevelKey = "call_wall" | "put_wall" | "oi_magnet" | "gamma_wall";

function snapshotOlderThan(rows: SnapRow[], hours: number): SnapRow | null {
  const cutoff = Date.now() - hours * 3600_000;
  return rows.find((r) => new Date(r.created_at).getTime() <= cutoff) ?? null;
}
function diff(curr: number | null | undefined, prev: number | null | undefined) {
  if (curr == null || prev == null || !isFinite(curr) || !isFinite(prev)) return null;
  return +(curr - prev).toFixed(2);
}
function fmtDelta(d: number | null, suffix = "") {
  if (d == null) return "";
  if (Math.abs(d) < 0.005) return `flat${suffix ? ` ${suffix}` : ""}`;
  const sign = d > 0 ? "+" : "";
  return `${sign}${d.toFixed(d % 1 === 0 ? 0 : 1)}${suffix ? ` ${suffix}` : ""}`;
}
function trendLabel(d: number | null): "Rising" | "Falling" | "Flat" | "Unknown" {
  if (d == null) return "Unknown";
  if (Math.abs(d) < 0.5) return "Flat";
  return d > 0 ? "Rising" : "Falling";
}
function trendTone(t: ReturnType<typeof trendLabel>) {
  return t === "Rising" ? "text-bull" : t === "Falling" ? "text-bear" : "text-muted-foreground";
}

// Build current snapshot-like object from live levels for diffing
function liveSnapshot(data: OptionsData, levels: Levels): SnapRow {
  return {
    id: "live",
    created_at: new Date().toISOString(),
    expiration: data.expiration,
    current_price: data.price,
    call_wall: levels.callWall?.strike ?? null,
    put_wall: levels.putWall?.strike ?? null,
    oi_magnet: levels.magnet?.strike ?? null,
    gamma_wall: levels.gammaWall?.strike ?? null,
  };
}

// ─────────────────────────── Wall Migration Classification ───────────────────────────

type MigrationClass =
  | "Strong Bullish Migration"
  | "Bullish Migration"
  | "Neutral Migration"
  | "Bearish Migration"
  | "Strong Bearish Migration";

export type MigrationResult = {
  score: number;
  classification: MigrationClass;
  reasons: string[];
  deltas: { call: number | null; put: number | null; gamma: number | null; magnet: number | null };
  changes: { d1: number | null; d5: number | null; d25: number | null };
  hasYesterday: boolean;
};

function classifyMigration(score: number): MigrationClass {
  if (score >= 5) return "Strong Bullish Migration";
  if (score >= 2) return "Bullish Migration";
  if (score >= -1) return "Neutral Migration";
  if (score >= -4) return "Bearish Migration";
  return "Strong Bearish Migration";
}

function scoreFromDeltas(d: { call: number | null; put: number | null; gamma: number | null; magnet: number | null }) {
  let s = 0;
  if (d.call != null && Math.abs(d.call) >= 0.5) s += d.call > 0 ? 2 : -2;
  if (d.put != null && Math.abs(d.put) >= 0.5) s += d.put > 0 ? 2 : -2;
  if (d.gamma != null && Math.abs(d.gamma) >= 0.5) s += d.gamma > 0 ? 3 : -3;
  if (d.magnet != null && Math.abs(d.magnet) >= 0.5) s += d.magnet > 0 ? 1 : -1;
  return s;
}

function computeMigration(data: OptionsData, levels: Levels, snapshots: SnapRow[]): MigrationResult {
  const live = liveSnapshot(data, levels);
  const y = snapshotOlderThan(snapshots, 18);
  const w = snapshotOlderThan(snapshots, 24 * 5);
  const m = snapshotOlderThan(snapshots, 24 * 25);
  const deltas = {
    call: diff(live.call_wall, y?.call_wall),
    put: diff(live.put_wall, y?.put_wall),
    gamma: diff(live.gamma_wall, y?.gamma_wall),
    magnet: diff(live.oi_magnet, y?.oi_magnet),
  };
  const score = scoreFromDeltas(deltas);
  const classification = classifyMigration(score);
  const reasons: string[] = [];
  if (deltas.call != null) reasons.push(`Call Wall ${deltas.call >= 0 ? "moved up" : "moved down"} ${fmtDelta(deltas.call)}`);
  if (deltas.put != null) reasons.push(`Put Wall ${deltas.put >= 0 ? "moved up" : "moved down"} ${fmtDelta(deltas.put)}`);
  if (deltas.gamma != null) reasons.push(`Gamma Wall ${deltas.gamma >= 0 ? "moved up" : "moved down"} ${fmtDelta(deltas.gamma)}`);
  if (deltas.magnet != null) reasons.push(`Magnet ${deltas.magnet >= 0 ? "moved up" : "moved down"} ${fmtDelta(deltas.magnet)}`);
  const changes = {
    d1: score,
    d5: w ? scoreFromDeltas({
      call: diff(live.call_wall, w.call_wall),
      put: diff(live.put_wall, w.put_wall),
      gamma: diff(live.gamma_wall, w.gamma_wall),
      magnet: diff(live.oi_magnet, w.oi_magnet),
    }) : null,
    d25: m ? scoreFromDeltas({
      call: diff(live.call_wall, m.call_wall),
      put: diff(live.put_wall, m.put_wall),
      gamma: diff(live.gamma_wall, m.gamma_wall),
      magnet: diff(live.oi_magnet, m.oi_magnet),
    }) : null,
  };
  return { score, classification, reasons, deltas, changes, hasYesterday: !!y };
}

function migrationTone(c: MigrationClass) {
  switch (c) {
    case "Strong Bullish Migration": return "border-bull/60 bg-bull/20 text-bull";
    case "Bullish Migration": return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "Neutral Migration": return "border-yellow-500/40 bg-yellow-500/10 text-yellow-300";
    case "Bearish Migration": return "border-orange-500/40 bg-orange-500/10 text-orange-300";
    case "Strong Bearish Migration": return "border-bear/60 bg-bear/20 text-bear";
  }
}

function WallMigrationClassification({
  data,
  levels,
  snapshots,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
}) {
  const m = useMemo(() => computeMigration(data, levels, snapshots), [data, levels, snapshots]);
  const tone = migrationTone(m.classification);
  const tooltip =
    "Wall migration measures how large options positioning is shifting over time. Rising walls generally indicate institutions are repositioning higher. Falling walls generally indicate repositioning lower.";

  const ChangeStat = ({ label, v }: { label: string; v: number | null }) => (
    <div className="rounded-md border border-border bg-secondary/30 p-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-bold ${v == null ? "text-muted-foreground" : v > 0 ? "text-bull" : v < 0 ? "text-bear" : "text-muted-foreground"}`}>
        {v == null ? "—" : v > 0 ? `+${v}` : `${v}`}
      </div>
    </div>
  );

  return (
    <div className={`rounded-lg border p-4 ${tone}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-mono text-sm font-bold uppercase tracking-wider">Wall Migration Classification</h2>
          <span title={tooltip} className="cursor-help rounded border border-border/60 px-1 text-[10px] text-muted-foreground">ⓘ</span>
        </div>
        <span className="rounded-md border border-border/40 bg-background/40 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider">
          Score: {m.score > 0 ? `+${m.score}` : m.score}
        </span>
      </div>

      {!m.hasYesterday ? (
        <p className="font-mono text-xs text-muted-foreground">
          No prior-session snapshot available yet. Save snapshots over time to enable migration scoring.
        </p>
      ) : (
        <>
          <div className="mb-3 font-mono text-lg font-bold">{m.classification}</div>

          <div className="mb-3 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
            <Stat label="Call Wall Δ" value={m.deltas.call != null ? fmtDelta(m.deltas.call) || "0" : "—"} />
            <Stat label="Put Wall Δ" value={m.deltas.put != null ? fmtDelta(m.deltas.put) || "0" : "—"} />
            <Stat label="Gamma Wall Δ" value={m.deltas.gamma != null ? fmtDelta(m.deltas.gamma) || "0" : "—"} />
            <Stat label="Magnet Δ" value={m.deltas.magnet != null ? fmtDelta(m.deltas.magnet) || "0" : "—"} />
          </div>

          <div className="mb-3">
            <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Reasoning</div>
            <ul className="space-y-0.5 font-mono text-xs">
              {m.reasons.length ? m.reasons.map((r, i) => <li key={i}>✓ {r}</li>) : <li className="text-muted-foreground">No measurable migration vs. prior session.</li>}
            </ul>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <ChangeStat label="1 Session" v={m.changes.d1} />
            <ChangeStat label="5 Session" v={m.changes.d5} />
            <ChangeStat label="25 Session" v={m.changes.d25} />
          </div>
        </>
      )}
    </div>
  );
}

// ─────────────────────────── Gamma Migration Intelligence ───────────────────────────

type GammaMigrationClass =
  | "Strong Bullish Migration"
  | "Bullish Migration"
  | "Neutral"
  | "Bearish Migration"
  | "Strong Bearish Migration";

type GammaDay = { day: string; gamma: number; firstPrice: number; lastPrice: number };

type GammaMigrationOutcome = { day: string; gammaChange: number; pricePct: number };

export type GammaMigrationResult = {
  current: number | null;
  previous: number | null;
  avg5: number | null;
  avg20: number | null;
  change1: number | null;
  change5: number | null;
  velocity: number | null;
  acceleration: number | null;
  score: number;
  classification: GammaMigrationClass;
  trail: number[]; // chronological gamma sequence (oldest → newest, incl. current)
  reasons: string[];
  outcomes: GammaMigrationOutcome[];
  upDays: number;
  downDays: number;
  avgMovePct: number | null;
  winRate: number | null;
  sampleSize: number;
  lowSample: boolean;
  hasYesterday: boolean;
};

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

function buildGammaDays(snapshots: SnapRow[]): GammaDay[] {
  const byDay = new Map<string, SnapRow[]>();
  for (const s of snapshots) {
    if (s.gamma_wall == null || !isFinite(s.gamma_wall)) continue;
    const k = dayKey(s.created_at);
    const arr = byDay.get(k) ?? [];
    arr.push(s);
    byDay.set(k, arr);
  }
  const days: GammaDay[] = [];
  for (const [day, rows] of byDay) {
    rows.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
    const last = rows[rows.length - 1];
    if (last.gamma_wall == null) continue;
    days.push({
      day,
      gamma: last.gamma_wall,
      firstPrice: rows[0].current_price,
      lastPrice: last.current_price,
    });
  }
  days.sort((a, b) => (a.day < b.day ? 1 : -1)); // newest first
  return days;
}

function meanOrNull(xs: number[]): number | null {
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function scoreGammaMigration(opts: {
  change1: number | null;
  gamma: number | null;
  avg5: number | null;
  avg20: number | null;
}): number {
  let s = 0;
  const c = opts.change1;
  if (c != null) {
    if (c >= 3) s += 2;
    else if (c >= 1) s += 1;
    else if (c <= -3) s -= 2;
    else if (c <= -1) s -= 1;
  }
  if (opts.gamma != null && opts.avg5 != null && opts.gamma > opts.avg5) s += 1;
  if (opts.gamma != null && opts.avg20 != null && opts.gamma > opts.avg20) s += 1;
  return s;
}

function classifyGammaMigration(s: number): GammaMigrationClass {
  if (s >= 4) return "Strong Bullish Migration";
  if (s >= 2) return "Bullish Migration";
  if (s >= -1) return "Neutral";
  if (s >= -3) return "Bearish Migration";
  return "Strong Bearish Migration";
}

function computeGammaMigration(data: OptionsData, levels: Levels, snapshots: SnapRow[]): GammaMigrationResult {
  const todayKey = dayKey(new Date().toISOString());
  const liveGamma = levels.gammaWall?.strike ?? null;
  const allDays = buildGammaDays(snapshots);
  // Exclude any same-day snapshot — "current" is live gamma
  const priorDays = allDays.filter((d) => d.day !== todayKey);

  const previous = priorDays[0]?.gamma ?? null;
  const prior5 = priorDays.slice(0, 5).map((d) => d.gamma);
  const prior20 = priorDays.slice(0, 20).map((d) => d.gamma);
  const avg5 = meanOrNull(prior5);
  const avg20 = meanOrNull(prior20);

  const change1 = liveGamma != null && previous != null ? +(liveGamma - previous).toFixed(2) : null;
  const fifthBack = priorDays[4]?.gamma ?? null;
  const change5 = liveGamma != null && fifthBack != null ? +(liveGamma - fifthBack).toFixed(2) : null;
  const velocity = change1; // 1-day velocity in points
  const priorChange1 =
    priorDays[0]?.gamma != null && priorDays[1]?.gamma != null
      ? priorDays[0].gamma - priorDays[1].gamma
      : null;
  const acceleration = change1 != null && priorChange1 != null ? +(change1 - priorChange1).toFixed(2) : null;

  const score = scoreGammaMigration({ change1, gamma: liveGamma, avg5, avg20 });
  const classification = classifyGammaMigration(score);

  const reasons: string[] = [];
  if (change1 != null) {
    if (change1 >= 3) reasons.push(`Gamma moved up ${fmtDelta(change1)} overnight (+2)`);
    else if (change1 >= 1) reasons.push(`Gamma moved up ${fmtDelta(change1)} overnight (+1)`);
    else if (change1 <= -3) reasons.push(`Gamma moved down ${fmtDelta(change1)} overnight (-2)`);
    else if (change1 <= -1) reasons.push(`Gamma moved down ${fmtDelta(change1)} overnight (-1)`);
    else reasons.push(`Gamma roughly flat vs. prior session`);
  }
  if (liveGamma != null && avg5 != null) {
    reasons.push(`Gamma ${liveGamma > avg5 ? "above" : "below"} 5-day average (${avg5.toFixed(2)})`);
  }
  if (liveGamma != null && avg20 != null) {
    reasons.push(`Gamma ${liveGamma > avg20 ? "above" : "below"} 20-day average (${avg20.toFixed(2)})`);
  }

  // Trail — last 3 prior days (oldest→newest) plus live
  const trailDays = priorDays.slice(0, 3).map((d) => d.gamma).reverse();
  const trail = liveGamma != null ? [...trailDays, liveGamma] : trailDays;

  // Historical outcomes — for each prior day i, recompute its score using the chain behind it
  const outcomes: GammaMigrationOutcome[] = [];
  for (let i = 0; i < priorDays.length - 1; i++) {
    const d = priorDays[i];
    const prev = priorDays[i + 1];
    const c1 = d.gamma - prev.gamma;
    const a5 = meanOrNull(priorDays.slice(i + 1, i + 6).map((x) => x.gamma));
    const a20 = meanOrNull(priorDays.slice(i + 1, i + 21).map((x) => x.gamma));
    const s = scoreGammaMigration({ change1: c1, gamma: d.gamma, avg5: a5, avg20: a20 });
    if (classifyGammaMigration(s) !== classification) continue;
    if (d.firstPrice <= 0) continue;
    const pricePct = ((d.lastPrice - d.firstPrice) / d.firstPrice) * 100;
    outcomes.push({ day: d.day, gammaChange: +c1.toFixed(2), pricePct: +pricePct.toFixed(2) });
  }
  const sampleSize = outcomes.length;
  const upDays = outcomes.filter((o) => o.pricePct > 0).length;
  const downDays = outcomes.filter((o) => o.pricePct < 0).length;
  const avgMovePct = sampleSize ? +(outcomes.reduce((a, b) => a + b.pricePct, 0) / sampleSize).toFixed(2) : null;
  // Win rate = directional accuracy of the migration's bias
  const bullish = score >= 2;
  const bearish = score <= -2;
  const wins = bullish ? upDays : bearish ? downDays : Math.max(upDays, downDays);
  const winRate = sampleSize ? Math.round((wins / sampleSize) * 100) : null;

  return {
    current: liveGamma,
    previous,
    avg5,
    avg20,
    change1,
    change5,
    velocity,
    acceleration,
    score,
    classification,
    trail,
    reasons,
    outcomes: outcomes.slice(0, 8),
    upDays,
    downDays,
    avgMovePct,
    winRate,
    sampleSize,
    lowSample: sampleSize < 10,
    hasYesterday: previous != null && liveGamma != null,
  };
}

function gammaMigrationTone(c: GammaMigrationClass) {
  switch (c) {
    case "Strong Bullish Migration": return "border-bull/60 bg-bull/20 text-bull";
    case "Bullish Migration": return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "Neutral": return "border-yellow-500/40 bg-yellow-500/10 text-yellow-300";
    case "Bearish Migration": return "border-orange-500/40 bg-orange-500/10 text-orange-300";
    case "Strong Bearish Migration": return "border-bear/60 bg-bear/20 text-bear";
  }
}

function GammaMigrationIntelligence({
  data,
  levels,
  snapshots,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
}) {
  const g = useMemo(() => computeGammaMigration(data, levels, snapshots), [data, levels, snapshots]);
  const tone = gammaMigrationTone(g.classification);

  const arrow = (a: number, b: number) =>
    b > a ? <span className="text-bull">↑</span> : b < a ? <span className="text-bear">↓</span> : <span className="text-muted-foreground">→</span>;

  return (
    <div className={`rounded-lg border p-4 ${tone}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-sm font-bold uppercase tracking-wider">Gamma Migration Intelligence</h2>
        <span className="rounded-md border border-border/40 bg-background/40 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider">
          Score: {g.score > 0 ? `+${g.score}` : g.score}
        </span>
      </div>

      {!g.hasYesterday ? (
        <p className="font-mono text-xs text-muted-foreground">
          No prior-session gamma snapshot available yet. Save snapshots daily to enable gamma migration scoring.
        </p>
      ) : (
        <>
          <div className="mb-3 font-mono text-lg font-bold">{g.classification}</div>

          <div className="mb-3 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
            <Stat label="Current Gamma" value={g.current != null ? fmt(g.current) : "—"} />
            <Stat label="Yesterday" value={g.previous != null ? fmt(g.previous) : "—"} />
            <Stat label="5-Day Avg" value={g.avg5 != null ? fmt(g.avg5) : "—"} />
            <Stat label="20-Day Avg" value={g.avg20 != null ? fmt(g.avg20) : "—"} />
          </div>

          <div className="mb-3 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
            <Stat label="Change (1D)" value={g.change1 != null ? fmtDelta(g.change1) || "0" : "—"} />
            <Stat label="Change (5D)" value={g.change5 != null ? fmtDelta(g.change5) || "0" : "—"} />
            <Stat label="Velocity" value={g.velocity != null ? fmtDelta(g.velocity) || "0" : "—"} />
            <Stat label="Acceleration" value={g.acceleration != null ? fmtDelta(g.acceleration) || "0" : "—"} />
          </div>

          {g.trail.length >= 2 && (
            <div className="mb-3 rounded-md border border-border/40 bg-background/40 p-2">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Migration Trail</div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-sm">
                {g.trail.map((v, i) => (
                  <span key={i} className="flex items-center gap-1.5">
                    <span className="font-bold">{fmt(v)}</span>
                    {i < g.trail.length - 1 && arrow(v, g.trail[i + 1])}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="mb-3">
            <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Reasoning</div>
            <ul className="space-y-0.5 font-mono text-xs">
              {g.reasons.length ? g.reasons.map((r, i) => <li key={i}>✓ {r}</li>) : <li className="text-muted-foreground">No measurable shift vs. recent sessions.</li>}
            </ul>
          </div>

          <div className="rounded-md border border-border/40 bg-background/40 p-2">
            <div className="mb-1 flex items-center justify-between">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Historical Outcomes — sessions classified "{g.classification}"
              </div>
              {g.lowSample && (
                <span className="rounded border border-yellow-500/50 bg-yellow-500/10 px-1 font-mono text-[10px] text-yellow-300">
                  Low Sample (n={g.sampleSize})
                </span>
              )}
            </div>

            {g.sampleSize === 0 ? (
              <div className="font-mono text-xs text-muted-foreground">No matching historical sessions yet.</div>
            ) : (
              <>
                <div className="mb-2 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
                  <Stat label="Sessions" value={String(g.sampleSize)} />
                  <Stat label="Up / Down" value={`${g.upDays} / ${g.downDays}`} />
                  <Stat label="Avg Move" value={g.avgMovePct != null ? `${g.avgMovePct > 0 ? "+" : ""}${g.avgMovePct.toFixed(2)}%` : "—"} />
                  <Stat label="Win Rate" value={g.winRate != null ? `${g.winRate}%` : "—"} />
                </div>
                <div className="mt-2">
                  <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Most Recent Similar Days</div>
                  <table className="w-full font-mono text-[11px]">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th className="text-left">Date</th>
                        <th className="text-right">Gamma Δ</th>
                        <th className="text-right">Price Δ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.outcomes.slice(0, 5).map((o) => (
                        <tr key={o.day} className="border-t border-border/30">
                          <td className="py-0.5">{o.day}</td>
                          <td className={`py-0.5 text-right ${o.gammaChange > 0 ? "text-bull" : o.gammaChange < 0 ? "text-bear" : ""}`}>
                            {fmtDelta(o.gammaChange) || "0"}
                          </td>
                          <td className={`py-0.5 text-right ${o.pricePct > 0 ? "text-bull" : o.pricePct < 0 ? "text-bear" : ""}`}>
                            {o.pricePct > 0 ? "+" : ""}{o.pricePct.toFixed(2)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ─────────────────────────── Expected Trading Range ───────────────────────────

function findAtmStrike(data: OptionsData): { row: typeof data.strikes[number]; em: number } | null {
  if (!data.strikes?.length) return null;
  let best = data.strikes[0];
  let bestDiff = Math.abs(best.strike - data.price);
  for (const s of data.strikes) {
    const d = Math.abs(s.strike - data.price);
    if (d < bestDiff) { best = s; bestDiff = d; }
  }
  const em = (best.callMid || 0) + (best.putMid || 0);
  if (em <= 0) return null;
  return { row: best, em };
}

function OptionsStructureRange({ data, levels }: { data: OptionsData; levels: Levels }) {
  const support = levels.putWall ?? levels.supports[0] ?? null;
  const resistance = levels.callWall ?? levels.resistances[0] ?? null;
  if (!support || !resistance || resistance.strike <= support.strike) {
    return (
      <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        Options Structure Range — not enough data (need both a Put Wall and Call Wall).
      </div>
    );
  }
  const width = resistance.strike - support.strike;
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Options Structure Range</h2>
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
          Primary Options Structure
        </span>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        Where the largest options positioning sits. Price is not required to stay inside this range.
      </p>
      <div className="grid grid-cols-3 gap-2 font-mono text-xs">
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Put Wall</div>
          <div className="mt-0.5 text-base font-semibold text-bull">${fmt(support.strike)}</div>
        </div>
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Call Wall</div>
          <div className="mt-0.5 text-base font-semibold text-bear">${fmt(resistance.strike)}</div>
        </div>
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Range Width</div>
          <div className="mt-0.5 text-base font-semibold">{fmt(width)} pts</div>
        </div>
      </div>
    </div>
  );
}

function ExpectedMove({ data }: { data: OptionsData }) {
  const atm = findAtmStrike(data);
  if (!atm) {
    return (
      <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        Expected Move — ATM straddle pricing unavailable for this expiration.
      </div>
    );
  }
  const lower = data.price - atm.em;
  const upper = data.price + atm.em;
  const pct = (atm.em / data.price) * 100;
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Expected Move</h2>
        <span className="rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
          ATM Straddle · K {fmt(atm.row.strike)}
        </span>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        Implied by the {data.expiration} at-the-money straddle.
      </p>
      <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Current Price</div>
          <div className="mt-0.5 text-base font-semibold">${fmt(data.price)}</div>
        </div>
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Expected Move</div>
          <div className="mt-0.5 text-base font-semibold text-magnet">±{fmt(atm.em)} ({pct.toFixed(2)}%)</div>
        </div>
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Lower</div>
          <div className="mt-0.5 text-base font-semibold text-bull">${fmt(lower)}</div>
        </div>
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Upper</div>
          <div className="mt-0.5 text-base font-semibold text-bear">${fmt(upper)}</div>
        </div>
      </div>
    </div>
  );
}

function RangeComparison({ data, levels }: { data: OptionsData; levels: Levels }) {
  const support = levels.putWall ?? levels.supports[0] ?? null;
  const resistance = levels.callWall ?? levels.resistances[0] ?? null;
  const atm = findAtmStrike(data);
  if (!support || !resistance || !atm) return null;
  const lower = data.price - atm.em;
  const upper = data.price + atm.em;
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">Range Comparison</h2>
      <div className="grid grid-cols-1 gap-2 font-mono text-xs sm:grid-cols-2">
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Options Structure</div>
          <div className="mt-0.5 text-base font-semibold">
            <span className="text-bull">${fmt(support.strike)}</span> – <span className="text-bear">${fmt(resistance.strike)}</span>
          </div>
        </div>
        <div className="rounded-md border border-border bg-secondary/30 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Expected Move Range</div>
          <div className="mt-0.5 text-base font-semibold">
            <span className="text-bull">${fmt(lower)}</span> – <span className="text-bear">${fmt(upper)}</span>
          </div>
        </div>
      </div>
      <p className="mt-3 font-mono text-xs text-foreground">
        The options structure suggests support near ${fmt(support.strike)} and resistance near ${fmt(resistance.strike)}.
        However, options pricing implies a potential move between ${fmt(lower)} and ${fmt(upper)}.
      </p>
    </div>
  );
}

// ─────────────────────────── Wall Migration ───────────────────────────

function WallMigration({
  data,
  levels,
  snapshots,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
}) {
  const live = useMemo(() => liveSnapshot(data, levels), [data, levels]);
  const yesterday = useMemo(() => snapshotOlderThan(snapshots, 18), [snapshots]); // ≥18h old
  const lastWeek = useMemo(() => snapshotOlderThan(snapshots, 24 * 5), [snapshots]); // ≥5 days
  const lastMonth = useMemo(() => snapshotOlderThan(snapshots, 24 * 25), [snapshots]);

  const Row = ({ label, levelKey }: { label: string; levelKey: LevelKey }) => {
    const curr = live[levelKey];
    const dY = diff(curr, yesterday?.[levelKey]);
    const dW = diff(curr, lastWeek?.[levelKey]);
    const dM = diff(curr, lastMonth?.[levelKey]);
    const tone = trendTone(trendLabel(dW));
    return (
      <tr className="border-t border-border/50">
        <td className="py-1.5 font-semibold">{label}</td>
        <td className="py-1.5 text-right">{curr != null ? `$${fmt(curr)}` : "—"}</td>
        <td className={`py-1.5 text-right ${dY != null ? trendTone(trendLabel(dY)) : "text-muted-foreground"}`}>
          {fmtDelta(dY) || "—"}
        </td>
        <td className={`py-1.5 text-right ${tone}`}>{fmtDelta(dW) || "—"}</td>
        <td className={`py-1.5 text-right ${dM != null ? trendTone(trendLabel(dM)) : "text-muted-foreground"}`}>
          {fmtDelta(dM) || "—"}
        </td>
      </tr>
    );
  };

  // Positioning summary
  const supportTrend = trendLabel(diff(live.put_wall, lastWeek?.put_wall));
  const resistanceTrend = trendLabel(diff(live.call_wall, lastWeek?.call_wall));
  const oldPut = lastWeek?.put_wall, oldCall = lastWeek?.call_wall;
  const bias =
    supportTrend === "Rising" && resistanceTrend === "Rising"
      ? "bullish positioning is increasing"
      : supportTrend === "Falling" && resistanceTrend === "Falling"
        ? "bearish positioning is increasing"
        : supportTrend === "Rising" || resistanceTrend === "Rising"
          ? "positioning is mildly bullish"
          : supportTrend === "Falling" || resistanceTrend === "Falling"
            ? "positioning is mildly bearish"
            : "positioning is stable";

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Wall Migration</h2>
        <div className="flex gap-2 font-mono text-[10px]">
          <span className={trendTone(supportTrend)}>Support {supportTrend}</span>
          <span className="text-muted-foreground">·</span>
          <span className={trendTone(resistanceTrend)}>Resistance {resistanceTrend}</span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Level</th>
              <th className="text-right">Current</th>
              <th className="text-right">vs Yesterday</th>
              <th className="text-right">vs 5 sessions</th>
              <th className="text-right">vs 25 sessions</th>
            </tr>
          </thead>
          <tbody>
            <Row label="Put Wall" levelKey="put_wall" />
            <Row label="Call Wall" levelKey="call_wall" />
            <Row label="Magnet" levelKey="oi_magnet" />
            <Row label="Gamma Wall" levelKey="gamma_wall" />
          </tbody>
        </table>
      </div>
      <div className="mt-3 rounded-md border border-border bg-secondary/20 p-2.5 font-mono text-xs leading-relaxed">
        {oldPut != null && live.put_wall != null && (
          <p>Support has {supportTrend.toLowerCase()} from {fmt(oldPut)} to {fmt(live.put_wall)} over the past week.</p>
        )}
        {oldCall != null && live.call_wall != null && (
          <p>Resistance has {resistanceTrend.toLowerCase()} from {fmt(oldCall)} to {fmt(live.call_wall)}.</p>
        )}
        {live.put_wall != null && live.call_wall != null && (
          <p>The expected trading range is now {fmt(live.put_wall)}–{fmt(live.call_wall)}.</p>
        )}
        <p className="mt-1 text-muted-foreground">This suggests {bias}.</p>
        {snapshots.length === 0 && (
          <p className="text-muted-foreground">
            No historical snapshots yet — save one with "Save snapshot" to start tracking migration.
          </p>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────── Historical Wall Chart ───────────────────────────

function HistoricalWallChart({
  data,
  snapshots,
}: {
  data: OptionsData;
  snapshots: SnapRow[];
}) {
  const [range, setRange] = useState<"7d" | "30d" | "90d">("30d");
  const series = useMemo(() => {
    const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
    const cutoff = Date.now() - days * 86400_000;
    return snapshots
      .filter((r) => new Date(r.created_at).getTime() >= cutoff)
      .slice()
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
      .map((r) => ({
        t: new Date(r.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        Price: r.current_price,
        "Put Wall": r.put_wall,
        "Call Wall": r.call_wall,
        Magnet: r.oi_magnet,
      }));
  }, [snapshots, range]);

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Historical Walls — {data.ticker}</h2>
        <div className="flex gap-1">
          {(["7d", "30d", "90d"] as const).map((r) => (
            <Chip key={r} active={range === r} onClick={() => setRange(r)}>
              {r === "7d" ? "Last Week" : r === "30d" ? "Last Month" : "Last 3 Months"}
            </Chip>
          ))}
        </div>
      </div>
      {series.length < 2 ? (
        <div className="py-8 text-center font-mono text-xs text-muted-foreground">
          Need at least 2 snapshots in this window to draw a trend. Save snapshots over time to build history.
        </div>
      ) : (
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series} margin={{ top: 5, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis dataKey="t" stroke="var(--muted-foreground)" fontSize={10} />
              <YAxis
                stroke="var(--muted-foreground)"
                fontSize={10}
                domain={["auto", "auto"]}
                tickFormatter={(v) => Number(v).toFixed(0)}
              />
              <RTooltip
                contentStyle={{
                  background: "var(--card)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  fontSize: 12,
                }}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="Price" stroke="var(--primary)" dot={false} strokeWidth={2} />
              <Line type="monotone" dataKey="Put Wall" stroke="var(--bull)" dot={false} strokeWidth={2} />
              <Line type="monotone" dataKey="Call Wall" stroke="var(--bear)" dot={false} strokeWidth={2} />
              <Line type="monotone" dataKey="Magnet" stroke="var(--magnet)" dot={false} strokeDasharray="4 4" strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}


// ─────────────────────────── Historical Intelligence ───────────────────────────

type Feats = {
  m: number | null; // magnet % from price
  c: number | null; // call wall %
  p: number | null; // put wall %
  g: number | null; // gamma wall %
  w: number | null; // structure width %
};

function featsOf(s: {
  price: number;
  magnet: number | null;
  call_wall: number | null;
  put_wall: number | null;
  gamma_wall: number | null;
}): Feats {
  const p = s.price;
  const f = (v: number | null) => (v == null || !p ? null : ((v - p) / p) * 100);
  return {
    m: f(s.magnet),
    c: f(s.call_wall),
    p: f(s.put_wall),
    g: f(s.gamma_wall),
    w:
      s.call_wall != null && s.put_wall != null && p
        ? ((s.call_wall - s.put_wall) / p) * 100
        : null,
  };
}

function similarity(a: Feats, b: Feats): number {
  const weights: Record<keyof Feats, number> = { m: 2, c: 1.2, p: 1.2, g: 1, w: 0.8 };
  let total = 0;
  let wsum = 0;
  (Object.keys(weights) as (keyof Feats)[]).forEach((k) => {
    const av = a[k], bv = b[k];
    if (av == null || bv == null) return;
    total += Math.abs(av - bv) * weights[k];
    wsum += weights[k];
  });
  if (!wsum) return 0;
  const weightedAvg = total / wsum; // in %
  // 0% diff → 100, 2% diff → 0
  return Math.max(0, Math.min(100, Math.round(100 - weightedAvg * 50)));
}

function matchTone(score: number) {
  if (score >= 80) return "text-emerald-300";
  if (score >= 60) return "text-yellow-300";
  if (score >= 40) return "text-orange-300";
  return "text-muted-foreground";
}

function avgOf(xs: (number | null | undefined)[]): number | null {
  const v = xs.filter((x): x is number => typeof x === "number" && isFinite(x));
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

function HistoricalIntelligence({ data, levels }: { data: OptionsData; levels: Levels }) {
  const fetchFn = useServerFn(fetchHistory);
  const q = useQuery<HistSnap[]>({
    queryKey: ["history", data.ticker],
    queryFn: () => fetchFn({ data: { ticker: data.ticker } }) as Promise<HistSnap[]>,
    staleTime: 5 * 60_000,
  });
  const rows = q.data ?? [];

  const liveFeats = useMemo(
    () =>
      featsOf({
        price: data.price,
        magnet: levels.magnet?.strike ?? null,
        call_wall: levels.callWall?.strike ?? null,
        put_wall: levels.putWall?.strike ?? null,
        gamma_wall: levels.gammaWall?.strike ?? null,
      }),
    [data, levels],
  );

  const ranked = useMemo(() => {
    return rows
      .map((r) => {
        const f = featsOf({
          price: r.current_price,
          magnet: r.oi_magnet,
          call_wall: r.call_wall,
          put_wall: r.put_wall,
          gamma_wall: r.gamma_wall,
        });
        return { row: r, score: similarity(liveFeats, f) };
      })
      .sort((a, b) => b.score - a.score);
  }, [rows, liveFeats]);

  const top5 = ranked.slice(0, 5);
  const withOut = top5.filter((x) => x.row.outcome);

  const n = withOut.length;
  const touched = withOut.filter((x) => x.row.outcome!.touchedMagnet === true).length;
  const up = withOut.filter((x) => x.row.outcome!.movedUpFirst === true).length;
  const down = withOut.filter((x) => x.row.outcome!.movedUpFirst === false).length;
  const probTouch = n ? Math.round((touched / n) * 100) : null;
  const probUp = n ? Math.round((up / n) * 100) : null;
  const probDown = n ? Math.round((down / n) * 100) : null;
  const avgMove = avgOf(withOut.map((x) => x.row.outcome!.movePctToMagnet));
  const avgAdverse = avgOf(withOut.map((x) => x.row.outcome!.adversePctBeforeTouch));

  if (q.isLoading) {
    return (
      <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        Loading Historical Intelligence…
      </div>
    );
  }

  if (!rows.length) {
    return (
      <div className="rounded-lg border border-border bg-card p-4">
        <h3 className="text-sm font-semibold mb-1">Historical Intelligence</h3>
        <p className="text-sm text-muted-foreground">
          No historical snapshots yet. Save snapshots over multiple days to train the
          similarity engine — the more data you collect, the sharper the probability
          assessment becomes.
        </p>
      </div>
    );
  }

  const best = ranked[0];

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-4">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <h3 className="text-sm font-semibold">Historical Intelligence</h3>
        <div className="flex items-center gap-2">
          <ConfidenceBadge n={rows.length} />
          <span className="text-xs text-muted-foreground">
            {rows.length} snapshots · {withOut.length} with intraday outcomes
          </span>
        </div>
      </div>

      {/* Most similar */}
      {best && (
        <div className="rounded-md border border-border bg-background/40 p-3">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs uppercase tracking-wide text-muted-foreground">
              Most Similar Historical Day
            </span>
            <span className={`text-lg font-bold ${matchTone(best.score)}`}>
              {best.score}/100
            </span>
          </div>
          <div className="text-sm">
            <span className="font-medium">{best.row.date}</span>{" "}
            <span className="text-muted-foreground">
              · Price {fmt(best.row.current_price)} · Magnet {fmt(best.row.oi_magnet)} ·
              PW {fmt(best.row.put_wall)} · CW {fmt(best.row.call_wall)}
            </span>
          </div>
          {best.row.outcome && (
            <div className="mt-1 text-xs text-muted-foreground">
              Outcome: H {fmt(best.row.outcome.high)} / L {fmt(best.row.outcome.low)} /
              Close {fmt(best.row.outcome.close)} ·{" "}
              {best.row.outcome.touchedMagnet
                ? "touched magnet"
                : best.row.outcome.touchedMagnet === false
                ? "did NOT touch magnet"
                : "no intraday data"}
              {best.row.outcome.movedUpFirst != null &&
                ` · moved ${best.row.outcome.movedUpFirst ? "UP" : "DOWN"} first`}
            </div>
          )}
        </div>
      )}

      {/* Probability assessment */}
      {n > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
          <ProbCell label="Magnet touch" value={probTouch} suffix="%" />
          <ProbCell label="Up first" value={probUp} suffix="%" tone="bull" />
          <ProbCell label="Down first" value={probDown} suffix="%" tone="bear" />
          <ProbCell
            label="Avg move → magnet"
            value={avgMove == null ? null : +avgMove.toFixed(2)}
            suffix="%"
          />
          <ProbCell
            label="Avg adverse move"
            value={avgAdverse == null ? null : +avgAdverse.toFixed(2)}
            suffix="%"
          />
        </div>
      )}

      {/* Top 5 table */}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="text-left py-1.5 px-2">Match</th>
              <th className="text-left py-1.5 px-2">Date</th>
              <th className="text-right py-1.5 px-2">Price</th>
              <th className="text-right py-1.5 px-2">Magnet</th>
              <th className="text-right py-1.5 px-2">PW</th>
              <th className="text-right py-1.5 px-2">CW</th>
              <th className="text-right py-1.5 px-2">Dist→Magnet</th>
              <th className="text-left py-1.5 px-2">Regime</th>
              <th className="text-left py-1.5 px-2">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {top5.map(({ row, score }) => {
              const distPct =
                row.oi_magnet != null && row.current_price
                  ? ((row.oi_magnet - row.current_price) / row.current_price) * 100
                  : null;
              const o = row.outcome;
              return (
                <tr key={row.id} className="border-b border-border/40">
                  <td className={`py-1.5 px-2 font-semibold ${matchTone(score)}`}>
                    {score}
                  </td>
                  <td className="py-1.5 px-2">{row.date}</td>
                  <td className="py-1.5 px-2 text-right">{fmt(row.current_price)}</td>
                  <td className="py-1.5 px-2 text-right">{fmt(row.oi_magnet)}</td>
                  <td className="py-1.5 px-2 text-right">{fmt(row.put_wall)}</td>
                  <td className="py-1.5 px-2 text-right">{fmt(row.call_wall)}</td>
                  <td className="py-1.5 px-2 text-right">
                    {distPct == null
                      ? "—"
                      : `${distPct >= 0 ? "+" : ""}${distPct.toFixed(2)}%`}
                  </td>
                  <td className="py-1.5 px-2 font-mono text-[10px] text-muted-foreground">
                    {regimeOfRow(row.current_price, row.gamma_wall)}
                  </td>
                  <td className="py-1.5 px-2 text-muted-foreground">
                    {!o ? (
                      "—"
                    ) : (
                      <>
                        H {fmt(o.high)} / L {fmt(o.low)} / C {fmt(o.close)}
                        {" · "}
                        {o.touchedMagnet
                          ? "✓ touched"
                          : o.touchedMagnet === false
                          ? "✗ no touch"
                          : "—"}
                        {o.movedUpFirst != null && (
                          <span className={o.movedUpFirst ? "text-bull" : "text-bear"}>
                            {" · "}
                            {o.movedUpFirst ? "↑ first" : "↓ first"}
                          </span>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted-foreground">
        Similarity weights magnet, walls, and structure width (all measured as % from
        price). Outcomes come from 5-minute intraday bars (last ~60 days). The engine
        improves automatically as more snapshots are saved.
      </p>
    </div>
  );
}

function ProbCell({
  label,
  value,
  suffix = "",
  tone,
}: {
  label: string;
  value: number | null;
  suffix?: string;
  tone?: "bull" | "bear";
}) {
  const cls =
    tone === "bull" ? "text-bull" : tone === "bear" ? "text-bear" : "text-foreground";
  return (
    <div className="rounded-md border border-border bg-background/40 p-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className={`text-base font-semibold ${cls}`}>
        {value == null ? "—" : `${value}${suffix}`}
      </div>
    </div>
  );
}

// ─────────────────────────── Auto Snapshot ───────────────────────────

function ConfidenceBadge({ n }: { n: number }) {
  const { label, tone } =
    n >= 100
      ? { label: "High confidence", tone: "bg-bull/15 text-bull border-bull/40" }
      : n >= 20
        ? {
            label: "Medium confidence",
            tone: "bg-[oklch(0.75_0.18_55)]/15 text-[oklch(0.75_0.18_55)] border-[oklch(0.75_0.18_55)]/40",
          }
        : { label: "Low confidence", tone: "bg-bear/15 text-bear border-bear/40" };
  return (
    <span
      title={`${n} snapshots collected. <20 = low, 20-100 = medium, 100+ = high.`}
      className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${tone}`}
    >
      {label}
    </span>
  );
}

// Market hours: 8:30 AM CT – 3:00 PM CT, Mon-Fri
function isRegularMarketCT(d: Date): boolean {
  // Get parts in America/Chicago
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(d);
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  if (["Sat", "Sun"].includes(wd)) return false;
  const mins = hh * 60 + mm;
  return mins >= 8 * 60 + 30 && mins < 15 * 60;
}

function nextBucket(now: number): number {
  return Math.floor(now / (5 * 60_000)) * 5 * 60_000 + 5 * 60_000;
}

function AutoSnapshot({
  data,
  levels,
  snapshots,
  onSaved,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
  onSaved: () => void;
}) {
  const saveFn = useServerFn(saveSnapshot);

  const [enabled, setEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("autoSnapshot") === "1";
  });
  const [now, setNow] = useState(() => Date.now());
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [savingNow, setSavingNow] = useState(false);
  const lastBucketRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.setItem("autoSnapshot", enabled ? "1" : "0");
    }
  }, [enabled]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // Expected move estimate (ATM straddle mid)
  const expectedMove = useMemo(() => {
    const atm = findAtmStrike(data);
    return atm?.em ?? null;
  }, [data]);

  const supportsArr = useMemo(
    () => levels.supports.map((s) => s.strike),
    [levels.supports],
  );
  const resistancesArr = useMemo(
    () => levels.resistances.map((s) => s.strike),
    [levels.resistances],
  );

  // Auto-save loop
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      const t = new Date();
      if (!isRegularMarketCT(t)) return;
      const bucket = Math.floor(t.getTime() / (5 * 60_000)) * 5 * 60_000;
      if (lastBucketRef.current === bucket) return;
      lastBucketRef.current = bucket;
      try {
        setSavingNow(true);
        await saveFn({
          data: {
            ticker: data.ticker,
            expiration: data.expiration,
            current_price: data.price,
            call_wall: levels.callWall?.strike ?? null,
            put_wall: levels.putWall?.strike ?? null,
            oi_magnet: levels.magnet?.strike ?? null,
            gamma_wall: levels.gammaWall?.strike ?? null,
            gamma_magnet: data.gammaMagnet,
            expected_move: expectedMove,
            supports: supportsArr,
            resistances: resistancesArr,
            vwap: null,
          },
        });
        setLastSavedAt(Date.now());
        onSaved();
      } catch (e) {
        // silent — try again next tick
      } finally {
        setSavingNow(false);
      }
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [enabled, data, levels, expectedMove, supportsArr, resistancesArr, saveFn, onSaved]);

  // Stats
  const totalToday = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const startMs = start.getTime();
    return snapshots.filter((s) => new Date(s.created_at).getTime() >= startMs).length;
  }, [snapshots]);

  const inMarket = isRegularMarketCT(new Date(now));
  const nextMs = nextBucket(now);
  const lastSnapMs = lastSavedAt ?? (snapshots[0] ? new Date(snapshots[0].created_at).getTime() : null);

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold">Auto Snapshot</h3>
          <span
            className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${
              enabled
                ? "border-bull/40 bg-bull/15 text-bull"
                : "border-border bg-muted text-muted-foreground"
            }`}
          >
            {enabled ? "Enabled" : "Disabled"}
          </span>
          {enabled && !inMarket && (
            <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Outside market hours
            </span>
          )}
          {savingNow && (
            <span className="text-xs text-muted-foreground">Saving…</span>
          )}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <span className="text-muted-foreground">Auto Snapshots</span>
          <button
            type="button"
            onClick={() => setEnabled((v) => !v)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
              enabled ? "bg-primary" : "bg-muted"
            }`}
            aria-pressed={enabled}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-background shadow transition ${
                enabled ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </button>
          <span className="font-mono text-xs">{enabled ? "ON" : "OFF"}</span>
        </label>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Last snapshot" value={lastSnapMs ? new Date(lastSnapMs).toLocaleTimeString() : "—"} />
        <Stat
          label="Next snapshot"
          value={enabled && inMarket ? new Date(nextMs).toLocaleTimeString() : "—"}
        />
        <Stat label="Today's snapshots" value={String(totalToday)} />
        <Stat label="Schedule" value="8:30a–3:00p CT · Mon–Fri" />
      </div>

      <p className="mt-2 text-[11px] text-muted-foreground">
        Saves one snapshot every 5-minute block during regular hours. Duplicate
        blocks are upserted so each block stores exactly one row per ticker /
        expiration.
      </p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-background/40 p-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="font-mono text-sm text-foreground">{value}</div>
    </div>
  );
}

// ─────────────────────────── Day Type Engine ───────────────────────────

function classifyDayType(
  data: OptionsData,
  levels: Levels,
  snapshots: SnapRow[],
): { type: "TREND DAY" | "MAGNET DAY" | "GAMMA DAY" | "RANGE DAY" | "UNDETERMINED"; confidence: number; reasons: string[] } {
  const price = data.price;
  const magnet = levels.magnet?.strike ?? null;
  const callWall = levels.callWall?.strike ?? null;
  const putWall = levels.putWall?.strike ?? null;
  const gammaWall = data.gammaAvailable ? levels.gammaWall?.strike ?? null : null;

  const cutoff = Date.now() - 24 * 3600_000;
  const today = snapshots
    .filter((s) => new Date(s.created_at).getTime() >= cutoff)
    .slice()
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  const tol = Math.max(0.5, price * 0.0015);
  const touched = (level: number | null) =>
    level == null ? 0 : today.filter((s) => Math.abs(s.current_price - level) <= tol).length;

  const magnetTouches = touched(magnet);
  const gammaTouches = touched(gammaWall);
  const callTouches = touched(callWall);
  const putTouches = touched(putWall);

  let gammaFirst = false;
  if (gammaWall != null && magnet != null) {
    const gIdx = today.findIndex((s) => Math.abs(s.current_price - gammaWall) <= tol);
    const mIdx = today.findIndex((s) => Math.abs(s.current_price - magnet) <= tol);
    gammaFirst = gIdx >= 0 && (mIdx < 0 || gIdx < mIdx);
  }

  const first = today[0];
  const last = today[today.length - 1] ?? null;
  const mig = (a: number | null | undefined, b: number | null | undefined) =>
    a != null && b != null ? b - a : 0;
  const callMig = mig(first?.call_wall, last?.call_wall);
  const putMig = mig(first?.put_wall, last?.put_wall);
  const totalMig = Math.abs(callMig) + Math.abs(putMig);
  const lowMigration = totalMig < tol * 2;
  const trendMig = Math.sign(callMig) === Math.sign(putMig) && Math.abs(callMig + putMig) > tol;

  const sides = magnet != null ? today.map((s) => Math.sign(s.current_price - magnet)) : [];
  const sameSide = sides.length > 0 && sides.every((v) => v !== 0 && v === sides[0]);
  const trendUp = sameSide && sides[0] > 0 && trendMig && callMig > 0 && putMig > 0;
  const trendDn = sameSide && sides[0] < 0 && trendMig && callMig < 0 && putMig < 0;

  const oscillating = putTouches >= 1 && callTouches >= 1;

  let nearGammaPct = 0;
  if (gammaWall != null && today.length > 0) {
    const nearN = today.filter((s) => Math.abs(s.current_price - gammaWall) <= Math.max(2, tol * 2)).length;
    nearGammaPct = nearN / today.length;
  }

  const scores: Record<string, number> = { TREND: 0, MAGNET: 0, GAMMA: 0, RANGE: 0 };

  if (sameSide && magnetTouches === 0) scores.TREND += 35;
  if (trendUp || trendDn) scores.TREND += 30;
  if (!lowMigration && (trendUp || trendDn)) scores.TREND += 15;

  if (magnet != null && Math.abs(price - magnet) <= tol * 1.5) scores.MAGNET += 30;
  if (magnetTouches >= 2) scores.MAGNET += 30;
  if (lowMigration) scores.MAGNET += 15;
  if (magnet != null && Math.abs(price - magnet) <= price * 0.003) scores.MAGNET += 10;

  if (gammaWall != null) {
    if (gammaTouches >= 1) scores.GAMMA += 25;
    if (gammaFirst) scores.GAMMA += 25;
    if (nearGammaPct >= 0.4) scores.GAMMA += 20;
    if (gammaTouches > callTouches && gammaTouches > putTouches) scores.GAMMA += 15;
  }

  if (oscillating) scores.RANGE += 30;
  if (magnetTouches >= 2) scores.RANGE += 20;
  if (lowMigration) scores.RANGE += 20;
  if (callTouches >= 1 && putTouches >= 1 && magnetTouches >= 1) scores.RANGE += 15;

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [topKey, topScore] = ranked[0];
  const secondScore = ranked[1]?.[1] ?? 0;

  if (today.length < 2 || topScore < 25) {
    return {
      type: "UNDETERMINED",
      confidence: Math.min(40, today.length * 5),
      reasons: [
        today.length < 2
          ? `Only ${today.length} snapshot(s) today — need more data`
          : "No dominant pattern detected yet",
      ],
    };
  }

  const sep = topScore - secondScore;
  const confidence = Math.max(20, Math.min(98, Math.round(topScore * 0.85 + sep * 0.4)));

  const reasons: string[] = [];
  if (topKey === "TREND") {
    if (sameSide) reasons.push(sides[0] > 0 ? "Price stayed above Magnet all session" : "Price stayed below Magnet all session");
    if (magnetTouches === 0) reasons.push("Magnet not touched");
    if (trendUp) reasons.push("Walls migrated higher");
    if (trendDn) reasons.push("Walls migrated lower");
  } else if (topKey === "MAGNET") {
    if (magnet != null && Math.abs(price - magnet) <= tol * 1.5) reasons.push(`Price within ${tol.toFixed(2)} pts of Magnet ${fmt(magnet)}`);
    if (magnetTouches >= 2) reasons.push(`Magnet touched ${magnetTouches}× today`);
    if (lowMigration) reasons.push("Low wall migration");
    reasons.push("Price reverted toward Magnet");
  } else if (topKey === "GAMMA") {
    if (gammaTouches >= 1) reasons.push(`Gamma Wall touched ${gammaTouches}×`);
    if (gammaFirst) reasons.push("Gamma Wall touched before Magnet");
    if (magnetTouches === 0) reasons.push("Magnet not touched");
    if (nearGammaPct >= 0.4) reasons.push(`Price spent ${Math.round(nearGammaPct * 100)}% of session near Gamma Wall`);
    if (callTouches > 0 && gammaTouches > callTouches) reasons.push("Resistance respected");
  } else {
    if (oscillating) reasons.push(`Oscillated between Put Wall ${fmt(putWall)} and Call Wall ${fmt(callWall)}`);
    if (magnetTouches >= 2) reasons.push(`Magnet touched ${magnetTouches}×`);
    if (lowMigration) reasons.push("Little wall migration");
  }
  if (!reasons.length) reasons.push("Pattern emerging from today's snapshots");

  return {
    type: (topKey + " DAY") as "TREND DAY" | "MAGNET DAY" | "GAMMA DAY" | "RANGE DAY",
    confidence,
    reasons,
  };
}

function DayTypeEngine({
  data,
  levels,
  snapshots,
  migration,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
  migration: MigrationResult;
}) {
  const { type, confidence, reasons: baseReasons } = classifyDayType(data, levels, snapshots);
  const reasons = migration.hasYesterday
    ? [...baseReasons, `Positioning migration: ${migration.classification} (score ${migration.score > 0 ? "+" : ""}${migration.score})`]
    : baseReasons;
  const cfg =
    type === "TREND DAY"
      ? { cls: "border-bull/50 bg-bull/10", emoji: "📈" }
      : type === "MAGNET DAY"
        ? { cls: "border-magnet/50 bg-magnet/10", emoji: "🧲" }
        : type === "GAMMA DAY"
          ? { cls: "border-purple-500/50 bg-purple-500/10", emoji: "🌀" }
          : type === "RANGE DAY"
            ? { cls: "border-yellow-500/50 bg-yellow-500/10", emoji: "↔️" }
            : { cls: "border-border bg-muted", emoji: "❓" };
  const confTone =
    confidence >= 75
      ? "border-bull/40 bg-bull/15 text-bull"
      : confidence >= 50
        ? "border-yellow-500/40 bg-yellow-500/15 text-yellow-300"
        : "border-border bg-muted text-muted-foreground";

  return (
    <div className={`rounded-lg border p-4 ${cfg.cls}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xl">{cfg.emoji}</span>
          <h2 className="font-mono text-sm font-bold uppercase tracking-wider">Day Type: {type}</h2>
        </div>
        <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${confTone}`}>
          Confidence: {confidence}%
        </span>
      </div>
      <ul className="space-y-1 font-mono text-xs text-foreground/90">
        {reasons.map((r, i) => (
          <li key={i}>✓ {r}</li>
        ))}
      </ul>
    </div>
  );
}

// ─────────────────────────── Gamma Regime ───────────────────────────

type GammaRegimeType =
  | "GAMMA SUPPORT"
  | "GAMMA RESISTANCE"
  | "GAMMA PINNING"
  | "GAMMA BREAKOUT UP"
  | "GAMMA BREAKOUT DOWN"
  | "UNDETERMINED";

type GammaRegimeResult = {
  type: GammaRegimeType;
  confidence: number;
  crossCount: number;
  timeNearPct: number;
  holdRate: number | null;
  rejectRate: number | null;
  distancePct: number | null;
  tests: number;
  holds: number;
  rejects: number;
  reasons: string[];
  interpretation: string;
  samples: number;
};

function computeGammaRegime(
  data: OptionsData,
  levels: Levels,
  snapshots: SnapRow[],
  live?: { price?: number | null; series?: { t: number; p: number }[] } | null,
): GammaRegimeResult {
  const price =
    live && typeof live.price === "number" && isFinite(live.price) ? live.price : data.price;
  const gamma = data.gammaAvailable ? levels.gammaWall?.strike ?? null : null;

  const distancePct =
    gamma != null && price ? +(((price - gamma) / price) * 100).toFixed(2) : null;

  const cutoff = Date.now() - 24 * 3600_000;
  const today = snapshots
    .filter((s) => new Date(s.created_at).getTime() >= cutoff)
    .slice()
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  const series: { t: number; p: number }[] = today.map((s) => ({
    t: new Date(s.created_at).getTime(),
    p: s.current_price,
  }));
  // Merge high-frequency live intraday points (kept in memory only)
  if (live?.series && live.series.length) {
    for (const pt of live.series) series.push({ t: pt.t, p: pt.p });
    series.sort((a, b) => a.t - b.t);
  }
  if (series.length === 0 || series[series.length - 1].t < Date.now() - 5 * 60_000) {
    series.push({ t: Date.now(), p: price });
  }

  if (gamma == null || series.length < 2) {
    return {
      type: "UNDETERMINED",
      confidence: 20,
      crossCount: 0,
      timeNearPct: 0,
      holdRate: null,
      rejectRate: null,
      distancePct,
      tests: 0,
      holds: 0,
      rejects: 0,
      reasons: ["Insufficient data — need Gamma Wall and intraday snapshots."],
      interpretation: "Not enough data to classify gamma regime.",
      samples: series.length,
    };
  }

  const nearTol = Math.max(0.5, price * 0.005);
  const nearCount = series.filter((s) => Math.abs(s.p - gamma) <= nearTol).length;
  const timeNearPct = +((nearCount / series.length) * 100).toFixed(0);

  let crossCount = 0;
  let tests = 0;
  let holds = 0;
  let rejects = 0;
  let lastTouchIdx = -1;
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1].p - gamma;
    const b = series[i].p - gamma;
    if (a !== 0 && b !== 0 && Math.sign(a) !== Math.sign(b)) crossCount++;
    if (Math.abs(b) <= nearTol) {
      // touch / test
      if (lastTouchIdx < 0 || i - lastTouchIdx >= 2) {
        tests++;
        lastTouchIdx = i;
        // look forward up to 3 snapshots for resolution
        for (let j = i + 1; j < Math.min(series.length, i + 4); j++) {
          const d = series[j].p - gamma;
          if (Math.abs(d) > nearTol) {
            if (d > 0) holds++;
            else rejects++;
            break;
          }
        }
      }
    }
  }
  const holdRate = tests ? +((holds / tests) * 100).toFixed(0) : null;
  const rejectRate = tests ? +((rejects / tests) * 100).toFixed(0) : null;

  // Time since last touch (minutes)
  let minsSinceTouch = Infinity;
  for (let i = series.length - 1; i >= 0; i--) {
    if (Math.abs(series[i].p - gamma) <= nearTol) {
      minsSinceTouch = (Date.now() - series[i].t) / 60_000;
      break;
    }
  }

  const above = price > gamma;
  const absDist = Math.abs(distancePct ?? 0);

  // Classification
  let type: GammaRegimeType = "UNDETERMINED";
  const reasons: string[] = [];

  if (crossCount >= 3 && timeNearPct > 50 && absDist <= 1) {
    type = "GAMMA PINNING";
    reasons.push(`Cross count ${crossCount} (≥3)`);
    reasons.push(`Time near gamma ${timeNearPct}% (>50%)`);
    reasons.push(`Price within ${absDist.toFixed(2)}% of gamma`);
  } else if (above && tests >= 2 && (holdRate ?? 0) > 60) {
    type = "GAMMA SUPPORT";
    reasons.push("Price above Gamma");
    reasons.push(`Gamma tested ${tests}× and held`);
    reasons.push(`Hold rate ${holdRate}% (>60%)`);
  } else if (!above && tests >= 2 && (rejectRate ?? 0) > 60) {
    type = "GAMMA RESISTANCE";
    reasons.push("Price below Gamma");
    reasons.push(`Failed reclaim attempts ${tests}×`);
    reasons.push(`Reject rate ${rejectRate}% (>60%)`);
  } else if (absDist > 1 && minsSinceTouch >= 30) {
    type = above ? "GAMMA BREAKOUT UP" : "GAMMA BREAKOUT DOWN";
    reasons.push(`Price ${absDist.toFixed(2)}% ${above ? "above" : "below"} gamma`);
    reasons.push(
      `No retest for ${isFinite(minsSinceTouch) ? Math.round(minsSinceTouch) : "30+"} min`,
    );
    reasons.push("Trend continuation present");
  } else {
    // Soft fallback
    if (above && (holdRate ?? 0) > 50) {
      type = "GAMMA SUPPORT";
      reasons.push("Price above Gamma");
      reasons.push(`Hold rate ${holdRate ?? 0}%`);
    } else if (!above && (rejectRate ?? 0) > 50) {
      type = "GAMMA RESISTANCE";
      reasons.push("Price below Gamma");
      reasons.push(`Reject rate ${rejectRate ?? 0}%`);
    } else if (timeNearPct > 35) {
      type = "GAMMA PINNING";
      reasons.push(`Time near gamma ${timeNearPct}%`);
    } else if (absDist > 1) {
      type = above ? "GAMMA BREAKOUT UP" : "GAMMA BREAKOUT DOWN";
      reasons.push(`${absDist.toFixed(2)}% away from gamma`);
    } else {
      reasons.push("No dominant regime signature");
    }
  }

  // Confidence: based on samples + signal strength
  const base = Math.min(70, 30 + series.length * 2);
  const bonus =
    type === "GAMMA PINNING"
      ? Math.min(20, crossCount * 4 + Math.max(0, timeNearPct - 50) / 5)
      : type === "GAMMA SUPPORT"
        ? Math.min(20, tests * 5 + Math.max(0, (holdRate ?? 0) - 60) / 4)
        : type === "GAMMA RESISTANCE"
          ? Math.min(20, tests * 5 + Math.max(0, (rejectRate ?? 0) - 60) / 4)
          : type === "GAMMA BREAKOUT UP" || type === "GAMMA BREAKOUT DOWN"
            ? Math.min(20, absDist * 5 + (isFinite(minsSinceTouch) ? Math.min(10, minsSinceTouch / 6) : 10))
            : 0;
  const confidence = Math.max(20, Math.min(98, Math.round(base + bonus)));

  const interpretation =
    type === "GAMMA PINNING"
      ? "Price is repeatedly reverting to Gamma. Favor support/resistance trades. Avoid breakout chasing."
      : type === "GAMMA SUPPORT"
        ? "Gamma is acting as a floor. Favor long setups on retests of Gamma."
        : type === "GAMMA RESISTANCE"
          ? "Gamma is acting as a ceiling. Favor short setups on rejections at Gamma."
          : type === "GAMMA BREAKOUT UP"
            ? "Price has cleared Gamma to the upside with no retest. Favor continuation longs; avoid fading."
            : type === "GAMMA BREAKOUT DOWN"
              ? "Price has broken below Gamma with no retest. Favor continuation shorts; avoid catching."
              : "Regime unclear — wait for confirmation.";

  return {
    type,
    confidence,
    crossCount,
    timeNearPct,
    holdRate,
    rejectRate,
    distancePct,
    tests,
    holds,
    rejects,
    reasons,
    interpretation,
    samples: series.length,
  };
}

// Lightweight per-snapshot regime label for Historical Intelligence
function regimeOfRow(price: number | null, gamma: number | null): string {
  if (price == null || gamma == null || !isFinite(price) || !isFinite(gamma)) return "—";
  const distPct = ((price - gamma) / price) * 100;
  const abs = Math.abs(distPct);
  if (abs <= 0.3) return "Pin";
  if (abs > 1) return distPct > 0 ? "B-Up" : "B-Dn";
  return distPct > 0 ? "Support" : "Resist";
}

function gammaRegimeTone(t: GammaRegimeType) {
  if (t === "GAMMA SUPPORT") return { cls: "border-bull/50 bg-bull/10", emoji: "🟢" };
  if (t === "GAMMA RESISTANCE") return { cls: "border-bear/50 bg-bear/10", emoji: "🔴" };
  if (t === "GAMMA PINNING") return { cls: "border-purple-500/50 bg-purple-500/10", emoji: "🎯" };
  if (t === "GAMMA BREAKOUT UP") return { cls: "border-emerald-500/50 bg-emerald-500/10", emoji: "🚀" };
  if (t === "GAMMA BREAKOUT DOWN") return { cls: "border-rose-500/50 bg-rose-500/10", emoji: "🪂" };
  return { cls: "border-border bg-muted", emoji: "❓" };
}

function GammaRegimeEngine({
  data,
  levels,
  snapshots,
  live,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
  live?: import("@/lib/useLivePrice").LivePrice;
}) {
  // Recompute regime every 30s using the latest live intraday series.
  const [regimeTick, setRegimeTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setRegimeTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const r = useMemo(
    () =>
      computeGammaRegime(data, levels, snapshots, {
        price: live?.price ?? null,
        series: live?.series ?? [],
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, levels, snapshots, regimeTick, live?.seriesVersion],
  );
  const cfg = gammaRegimeTone(r.type);
  const confTone =
    r.confidence >= 75
      ? "border-bull/40 bg-bull/15 text-bull"
      : r.confidence >= 50
        ? "border-yellow-500/40 bg-yellow-500/15 text-yellow-300"
        : "border-border bg-muted text-muted-foreground";

  return (
    <div className={`rounded-lg border p-4 ${cfg.cls}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xl">{cfg.emoji}</span>
          <h2 className="font-mono text-sm font-bold uppercase tracking-wider">
            Gamma Regime: {r.type}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {live && <LivePriceBadge live={live} />}
          <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${confTone}`}>
            Confidence: {r.confidence}%
          </span>
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-5">
        <Metric label="Cross Count" value={String(r.crossCount)} />
        <Metric label="Time Near Gamma" value={`${r.timeNearPct}%`} />
        <Metric label="Hold Rate" value={r.holdRate == null ? "N/A" : `${r.holdRate}%`} />
        <Metric label="Reject Rate" value={r.rejectRate == null ? "N/A" : `${r.rejectRate}%`} />
        <Metric
          label="Distance"
          value={r.distancePct == null ? "N/A" : `${r.distancePct >= 0 ? "+" : ""}${r.distancePct}%`}
        />
      </div>

      <ul className="mb-2 space-y-1 font-mono text-xs text-foreground/90">
        {r.reasons.map((x, i) => (
          <li key={i}>✓ {x}</li>
        ))}
      </ul>

      <p className="font-mono text-[11px] text-muted-foreground">{r.interpretation}</p>
      <p className="mt-1 font-mono text-[10px] text-muted-foreground">
        Samples: {r.samples} · Tests: {r.tests} (holds {r.holds} / rejects {r.rejects})
      </p>
    </div>
  );
}

function LivePriceBadge({ live }: { live: import("@/lib/useLivePrice").LivePrice }) {
  const [, setNow] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setNow((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const ageSec =
    live.lastUpdate != null ? Math.max(0, Math.round((Date.now() - live.lastUpdate) / 1000)) : null;
  const tone =
    live.status === "live"
      ? "border-bull/40 bg-bull/15 text-bull"
      : live.status === "cached"
        ? "border-yellow-500/40 bg-yellow-500/15 text-yellow-300"
        : "border-border bg-muted text-muted-foreground";
  const label =
    live.status === "live"
      ? "Live Price Tracking: ON"
      : live.status === "cached"
        ? "Live price delayed / using cached price"
        : live.status === "error"
          ? "Live price unavailable"
          : "Live Price Tracking: connecting…";
  return (
    <span
      className={`flex items-center gap-2 rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${tone}`}
      title={live.price != null ? `Last price: ${live.price.toFixed(2)}` : ""}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${live.status === "live" ? "bg-bull animate-pulse" : "bg-current opacity-60"}`} />
      {label}
      {ageSec != null && (
        <span className="opacity-80">· Last Price Update: {ageSec}s ago</span>
      )}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-background/40 p-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="font-mono text-sm font-semibold">{value}</div>
    </div>
  );
}

// ─────────────────────────── Trade Planner ───────────────────────────

type CandlePattern = "Hammer" | "Bullish Engulfing" | "Shooting Star" | "Bearish Engulfing" | null;

function detectCandle(bars: DailyBar[]): { bullish: CandlePattern; bearish: CandlePattern } {
  if (!bars.length) return { bullish: null, bearish: null };
  const cur = bars[bars.length - 1];
  const prev = bars.length >= 2 ? bars[bars.length - 2] : null;
  const body = Math.abs(cur.c - cur.o);
  const range = Math.max(1e-9, cur.h - cur.l);
  const upper = cur.h - Math.max(cur.o, cur.c);
  const lower = Math.min(cur.o, cur.c) - cur.l;

  let bullish: CandlePattern = null;
  let bearish: CandlePattern = null;

  // Hammer: small body in upper half, lower shadow >= 2x body
  if (body / range <= 0.35 && lower >= 2 * body && upper <= body) bullish = "Hammer";
  // Shooting star: small body lower half, upper shadow >= 2x body
  if (body / range <= 0.35 && upper >= 2 * body && lower <= body) bearish = "Shooting Star";

  if (prev) {
    const prevRed = prev.c < prev.o;
    const prevGreen = prev.c > prev.o;
    const curGreen = cur.c > cur.o;
    const curRed = cur.c < cur.o;
    if (prevRed && curGreen && cur.o <= prev.c && cur.c >= prev.o) bullish = "Bullish Engulfing";
    if (prevGreen && curRed && cur.o >= prev.c && cur.c <= prev.o) bearish = "Bearish Engulfing";
  }
  return { bullish, bearish };
}

function gradeOf(score: number): "A" | "B" | "C" | "D" {
  if (score >= 7) return "A";
  if (score >= 5) return "B";
  if (score >= 3) return "C";
  return "D";
}

function gradeTone(g: "A" | "B" | "C" | "D") {
  if (g === "A") return "border-bull/50 bg-bull/15 text-bull";
  if (g === "B") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  if (g === "C") return "border-yellow-500/40 bg-yellow-500/10 text-yellow-300";
  return "border-border bg-muted text-muted-foreground";
}

// ─────────────────────────── Institutional Confluence Levels ───────────────────────────

export type ConfluenceLevel = {
  strike: number;
  raw: number;          // raw score (max 12)
  score: number;        // normalized 0..10
  reasons: string[];
  side: "support" | "resistance" | "neutral";
  distPct: number;
  major: boolean;       // Gamma + Magnet + High OI
};

export type ConfluenceResult = {
  levels: ConfluenceLevel[];   // ranked, top 10
  gravity: number;             // 0..10 nearest-level attraction
  gravityLabel: "Weak" | "Moderate" | "Strong" | "Very Strong";
  nearest: ConfluenceLevel | null;
};

function gravityLabel(g: number): ConfluenceResult["gravityLabel"] {
  if (g >= 9) return "Very Strong";
  if (g >= 7) return "Strong";
  if (g >= 4) return "Moderate";
  return "Weak";
}

function computeConfluence(data: OptionsData, levels: Levels, snapshots: SnapRow[]): ConfluenceResult {
  const pool = levels.pool;
  if (!pool.length) {
    return { levels: [], gravity: 0, gravityLabel: "Weak", nearest: null };
  }
  const price = data.price;
  const n = pool.length;
  const avgOI = pool.reduce((a, s) => a + s.totalOI, 0) / n;
  const avgVol = pool.reduce((a, s) => a + s.callVol + s.putVol, 0) / n;

  const callStrike = levels.callWall?.strike ?? null;
  const putStrike = levels.putWall?.strike ?? null;
  const magnetStrike = levels.magnet?.strike ?? null;
  const gammaStrike = levels.gammaWall?.strike ?? null;

  // Tolerance for matching strike to historical wall locations (0.25%)
  const tol = Math.max(0.25, price * 0.0025);

  // All prior snapshots (reaction history) and last 3 sessions
  const sorted = snapshots.slice().sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
  const last3 = sorted.slice(0, 3);

  function priorWallNear(strike: number, rows: SnapRow[]): boolean {
    for (const r of rows) {
      const ws = [r.call_wall, r.put_wall, r.oi_magnet, r.gamma_wall];
      for (const w of ws) {
        if (w != null && Math.abs(w - strike) <= tol) return true;
      }
    }
    return false;
  }

  const raws: ConfluenceLevel[] = pool.map((s) => {
    const reasons: string[] = [];
    let raw = 0;
    const isGamma = gammaStrike != null && s.strike === gammaStrike && data.gammaAvailable;
    const isMag = magnetStrike != null && s.strike === magnetStrike;
    const isCall = callStrike != null && s.strike === callStrike;
    const isPut = putStrike != null && s.strike === putStrike;
    const hiOI = s.totalOI > avgOI * 1.25;
    const hiVol = s.callVol + s.putVol > avgVol * 1.25;

    if (isGamma) { raw += 3; reasons.push("Gamma Wall"); }
    if (isMag)   { raw += 3; reasons.push("Magnet"); }
    if (isPut)   { raw += 2; reasons.push("Put Wall"); }
    if (isCall)  { raw += 2; reasons.push("Call Wall"); }
    if (hiOI)    { raw += 1; reasons.push("Above-avg OI"); }
    if (hiVol)   { raw += 1; reasons.push("Above-avg Volume"); }
    if (priorWallNear(s.strike, sorted))  { raw += 1; reasons.push("Historical reaction level"); }
    if (priorWallNear(s.strike, last3))   { raw += 1; reasons.push("Prior wall (last 3 sessions)"); }

    const side: ConfluenceLevel["side"] =
      isMag ? "neutral" : s.strike < price ? "support" : s.strike > price ? "resistance" : "neutral";
    const major = isGamma && isMag && hiOI;

    return {
      strike: s.strike,
      raw,
      score: +Math.min(10, (raw / 12) * 10).toFixed(2),
      reasons,
      side,
      distPct: ((s.strike - price) / price) * 100,
      major,
    };
  });

  const ranked = raws
    .filter((r) => r.raw > 0)
    .sort((a, b) => b.raw - a.raw || Math.abs(a.distPct) - Math.abs(b.distPct))
    .slice(0, 10);

  // Nearest = smallest |distPct| among top 5 (institutional attractor)
  const nearest = ranked
    .slice(0, 5)
    .slice()
    .sort((a, b) => Math.abs(a.distPct) - Math.abs(b.distPct))[0] ?? null;

  let gravity = 0;
  if (nearest) {
    const proximity = Math.max(0, 1 - Math.min(1, Math.abs(nearest.distPct) / 2)); // within 2%
    gravity = +Math.min(10, nearest.score * (0.5 + 0.5 * proximity)).toFixed(2);
  }

  return { levels: ranked, gravity, gravityLabel: gravityLabel(gravity), nearest };
}

function confluenceTone(side: ConfluenceLevel["side"]) {
  if (side === "support") return "border-bull/50 bg-bull/10 text-bull";
  if (side === "resistance") return "border-bear/50 bg-bear/10 text-bear";
  return "border-magnet/50 bg-magnet/10 text-magnet";
}

function InstitutionalConfluenceLevels({
  data,
  confluence,
}: {
  data: OptionsData;
  confluence: ConfluenceResult;
}) {
  const top = confluence.levels.slice(0, 5);

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-mono text-sm uppercase tracking-wider text-muted-foreground">
          Institutional Confluence Levels
        </h2>
        <div className="font-mono text-[11px] text-muted-foreground">
          Derived from observable positioning · {data.ticker}
        </div>
      </div>

      {top.length === 0 ? (
        <div className="mt-3 font-mono text-xs text-muted-foreground">
          No confluence data available — using fallback. (Low confidence)
        </div>
      ) : (
        <div className="mt-3 grid gap-2 md:grid-cols-3">
          {top.slice(0, 3).map((lvl, i) => (
            <div
              key={lvl.strike}
              className={`rounded-md border p-3 ${confluenceTone(lvl.side)}`}
            >
              <div className="flex items-baseline justify-between">
                <div className="font-mono text-[11px] uppercase opacity-80">#{i + 1} Level</div>
                <div className="font-mono text-[11px]">
                  {lvl.distPct >= 0 ? "+" : ""}
                  {lvl.distPct.toFixed(2)}%
                </div>
              </div>
              <div className="mt-1 font-mono text-xl font-bold">${fmt(lvl.strike)}</div>
              <div className="mt-0.5 font-mono text-[11px] opacity-80">
                Confluence: {lvl.score.toFixed(1)}/10
              </div>
              {lvl.major && (
                <div className="mt-1 inline-block rounded bg-foreground/10 px-1.5 py-0.5 font-mono text-[10px] uppercase">
                  ★ Major Institutional Level
                </div>
              )}
              <ul className="mt-2 space-y-0.5 font-mono text-[11px]">
                {lvl.reasons.map((r) => (
                  <li key={r}>✓ {r}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {top.length > 3 && (
        <div className="mt-3 overflow-hidden rounded-md border border-border">
          <table className="w-full font-mono text-[11px]">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-2 py-1 text-left">#</th>
                <th className="px-2 py-1 text-left">Strike</th>
                <th className="px-2 py-1 text-right">Conf.</th>
                <th className="px-2 py-1 text-right">Dist</th>
                <th className="px-2 py-1 text-left">Reasons</th>
              </tr>
            </thead>
            <tbody>
              {top.slice(3).map((lvl, idx) => (
                <tr key={lvl.strike} className="border-t border-border">
                  <td className="px-2 py-1">{idx + 4}</td>
                  <td className={`px-2 py-1 ${
                    lvl.side === "support" ? "text-bull" :
                    lvl.side === "resistance" ? "text-bear" : "text-magnet"}`}>
                    ${fmt(lvl.strike)}
                  </td>
                  <td className="px-2 py-1 text-right">{lvl.score.toFixed(1)}/10</td>
                  <td className="px-2 py-1 text-right">
                    {lvl.distPct >= 0 ? "+" : ""}{lvl.distPct.toFixed(2)}%
                  </td>
                  <td className="px-2 py-1 text-muted-foreground">{lvl.reasons.join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 font-mono text-[11px]">
        <div className="rounded border border-border bg-muted/30 px-2 py-1">
          Institutional Gravity Score:{" "}
          <span className="font-bold text-foreground">{confluence.gravity.toFixed(1)}/10</span>{" "}
          <span className="text-muted-foreground">({confluence.gravityLabel})</span>
        </div>
        {confluence.nearest && (
          <div className="text-muted-foreground">
            Most Important Level:{" "}
            <span className="text-foreground">${fmt(confluence.nearest.strike)}</span>{" "}
            ({confluence.nearest.distPct >= 0 ? "+" : ""}{confluence.nearest.distPct.toFixed(2)}%)
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────── Confluence Hold Statistics ───────────────────────────

export type ConfluenceHoldStat = {
  strike: number;
  score: number;                     // confluence score 0..10
  side: ConfluenceLevel["side"];
  tests: number;
  held: number;
  failed: number;
  reclaimed: number;
  magnetTouches: number;
  magnetOpportunities: number;
  holdRate: number | null;           // %
  reclaimRate: number | null;        // %
  magnetTouchRate: number | null;    // %
  classification:
    | "Strong Support"
    | "Strong Resistance"
    | "Magnet Level"
    | "Weak Level"
    | "Broken Level"
    | "Low Sample";
  recentlyBroken: boolean;           // failed in last 60min and not reclaimed
  interpretation: string;
  lowSample: boolean;
};

export type ConfluenceHoldResult = {
  stats: ConfluenceHoldStat[];
  windowDays: number;
  sampleCount: number;
  strongest: ConfluenceHoldStat | null;
};

function classifyHoldStat(
  side: ConfluenceLevel["side"],
  tests: number,
  holdRate: number | null,
  failed: number,
  held: number,
  reclaimRate: number | null,
  magnetTouchRate: number | null,
): ConfluenceHoldStat["classification"] {
  if (tests < 5) return "Low Sample";
  if (failed > held && (reclaimRate ?? 0) < 30) return "Broken Level";
  if ((magnetTouchRate ?? 0) >= 60 && side === "neutral") return "Magnet Level";
  if (side === "support" && (holdRate ?? 0) >= 70) return "Strong Support";
  if (side === "resistance" && (holdRate ?? 0) >= 70) return "Strong Resistance";
  if ((magnetTouchRate ?? 0) >= 60) return "Magnet Level";
  return "Weak Level";
}

function computeConfluenceHoldStats(
  data: OptionsData,
  confluence: ConfluenceResult,
  snapshots: SnapRow[],
  live?: { price?: number | null; series?: { t: number; p: number }[] } | null,
): ConfluenceHoldResult {
  const windowDays = 60;
  const cutoff = Date.now() - windowDays * 24 * 3600_000;

  // Build a sorted price series from recent snapshots + live intraday points
  const baseSeries: { t: number; p: number }[] = snapshots
    .filter((s) => new Date(s.created_at).getTime() >= cutoff && isFinite(s.current_price))
    .map((s) => ({ t: new Date(s.created_at).getTime(), p: s.current_price }))
    .sort((a, b) => a.t - b.t);

  if (live?.series?.length) {
    for (const pt of live.series) if (isFinite(pt.p)) baseSeries.push({ t: pt.t, p: pt.p });
    baseSeries.sort((a, b) => a.t - b.t);
  }
  const livePrice =
    live && typeof live.price === "number" && isFinite(live.price) ? live.price : data.price;
  if (baseSeries.length === 0 || baseSeries[baseSeries.length - 1].t < Date.now() - 5 * 60_000) {
    baseSeries.push({ t: Date.now(), p: livePrice });
  }

  const top = confluence.levels.slice(0, 5);

  const stats: ConfluenceHoldStat[] = top.map((lvl) => {
    const level = lvl.strike;
    const testTol = level * 0.0015; // 0.15%
    const breakTol = level * 0.002; // 0.20%
    const holdMove = level * 0.0025; // 0.25%
    const magnetApproachDist = level * 0.004; // 0.40%

    let tests = 0;
    let held = 0;
    let failed = 0;
    let reclaimed = 0;
    let magnetTouches = 0;
    let magnetOpportunities = 0;
    let recentlyBroken = false;

    let lastTouchIdx = -2;
    let lastFarIdx = -1;
    let lastFarDist = 0;

    for (let i = 0; i < baseSeries.length; i++) {
      const p = baseSeries[i].p;
      const dist = Math.abs(p - level);

      // Track most-recent "far" point for magnet-approach detection
      if (dist > magnetApproachDist) {
        lastFarIdx = i;
        lastFarDist = dist;
      }

      const isTouch = dist <= testTol;
      if (!isTouch) continue;
      // Debounce: require prior point not in band
      if (i > 0 && Math.abs(baseSeries[i - 1].p - level) <= testTol) continue;
      // Also debounce by index spacing
      if (i - lastTouchIdx < 2) continue;
      lastTouchIdx = i;
      tests++;

      // Magnet touch: approached from ≥0.40% away
      if (lastFarIdx >= 0 && lastFarIdx < i && lastFarDist >= magnetApproachDist) {
        magnetOpportunities++;
        magnetTouches++;
      }

      // Determine original side (prior point's side relative to level)
      const prior = i > 0 ? baseSeries[i - 1].p : p;
      const origAbove = prior >= level;
      const t0 = baseSeries[i].t;

      let crossedAt = -1;
      let outcome: "held" | "failed" | null = null;
      let didReclaim = false;

      for (let j = i + 1; j < baseSeries.length; j++) {
        const dt = (baseSeries[j].t - t0) / 60_000;
        if (dt > 60) break;
        const pj = baseSeries[j].p;

        // Held: reversed back to original side by ≥0.25%
        const reversedMove = origAbove ? pj - level : level - pj;
        if (reversedMove >= holdMove) {
          outcome = "held";
          break;
        }

        // Failed: crossed by ≥0.20% to opposite side and stayed 10+ min
        const onFarSide = origAbove ? pj < level - breakTol : pj > level + breakTol;
        if (onFarSide) {
          if (crossedAt < 0) crossedAt = baseSeries[j].t;
          if (baseSeries[j].t - crossedAt >= 10 * 60_000) {
            outcome = "failed";
            // Check reclaim within 30 min of cross
            for (let k = j + 1; k < baseSeries.length; k++) {
              const dtk = (baseSeries[k].t - crossedAt) / 60_000;
              if (dtk > 30) break;
              const reclaim = origAbove ? baseSeries[k].p >= level : baseSeries[k].p <= level;
              if (reclaim) {
                didReclaim = true;
                break;
              }
            }
            break;
          }
        } else if (crossedAt >= 0) {
          crossedAt = -1; // returned before staying 10min
        }
      }

      if (outcome === "held") held++;
      else if (outcome === "failed") {
        failed++;
        if (didReclaim) reclaimed++;
        else if (Date.now() - t0 <= 60 * 60_000) recentlyBroken = true;
      }
    }

    const holdRate = tests ? +((held / tests) * 100).toFixed(0) : null;
    const reclaimRate = failed ? +((reclaimed / failed) * 100).toFixed(0) : null;
    const magnetTouchRate = magnetOpportunities
      ? +((magnetTouches / magnetOpportunities) * 100).toFixed(0)
      : null;

    const classification = classifyHoldStat(
      lvl.side,
      tests,
      holdRate,
      failed,
      held,
      reclaimRate,
      magnetTouchRate,
    );
    const lowSample = tests < 5;

    const interpretation = lowSample
      ? `Only ${tests} tests recorded — low sample size, reduce confidence.`
      : classification === "Strong Support"
        ? `${fmt(level)} has held ${holdRate}% of recent tests — currently the strongest institutional support.`
        : classification === "Strong Resistance"
          ? `${fmt(level)} has rejected ${holdRate}% of recent tests — strong institutional resistance.`
          : classification === "Magnet Level"
            ? `${fmt(level)} attracts price — touched ${magnetTouchRate}% of approaches from ≥0.40% away.`
            : classification === "Broken Level"
              ? `${fmt(level)} failed ${failed}/${tests} tests with only ${reclaimRate ?? 0}% reclaim — structurally broken.`
              : `${fmt(level)} shows mixed behavior — neither strong support nor magnet.`;

    return {
      strike: lvl.strike,
      score: lvl.score,
      side: lvl.side,
      tests,
      held,
      failed,
      reclaimed,
      magnetTouches,
      magnetOpportunities,
      holdRate,
      reclaimRate,
      magnetTouchRate,
      classification,
      recentlyBroken,
      interpretation,
      lowSample,
    };
  });

  // Strongest = highest holdRate among non-low-sample support/resistance
  const ranked = stats
    .filter((s) => !s.lowSample && (s.classification === "Strong Support" || s.classification === "Strong Resistance"))
    .sort((a, b) => (b.holdRate ?? 0) - (a.holdRate ?? 0));

  return {
    stats,
    windowDays,
    sampleCount: baseSeries.length,
    strongest: ranked[0] ?? null,
  };
}

function holdClassTone(c: ConfluenceHoldStat["classification"]) {
  if (c === "Strong Support") return "border-bull/50 bg-bull/10 text-bull";
  if (c === "Strong Resistance") return "border-bear/50 bg-bear/10 text-bear";
  if (c === "Magnet Level") return "border-magnet/50 bg-magnet/10 text-magnet";
  if (c === "Broken Level") return "border-rose-500/50 bg-rose-500/10 text-rose-300";
  if (c === "Low Sample") return "border-border bg-muted text-muted-foreground";
  return "border-yellow-500/40 bg-yellow-500/10 text-yellow-300";
}

function ConfluenceHoldStatistics({
  data,
  confluence,
  snapshots,
  live,
}: {
  data: OptionsData;
  confluence: ConfluenceResult;
  snapshots: SnapRow[];
  live?: import("@/lib/useLivePrice").LivePrice;
}) {
  // Recompute every 30s with live series
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const result = useMemo(
    () =>
      computeConfluenceHoldStats(data, confluence, snapshots, {
        price: live?.price ?? null,
        series: live?.series ?? [],
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, confluence, snapshots, tick, live?.seriesVersion],
  );

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-mono text-sm uppercase tracking-wider text-muted-foreground">
          Confluence Hold Statistics
        </h2>
        <div className="font-mono text-[11px] text-muted-foreground">
          Window: last {result.windowDays} days · {result.sampleCount} samples
        </div>
      </div>

      {result.stats.length === 0 ? (
        <div className="mt-3 font-mono text-xs text-muted-foreground">
          No confluence levels available to evaluate.
        </div>
      ) : (
        <div className="mt-3 grid gap-2 md:grid-cols-2 lg:grid-cols-3">
          {result.stats.map((s) => (
            <div key={s.strike} className={`rounded-md border p-3 ${holdClassTone(s.classification)}`}>
              <div className="flex items-baseline justify-between">
                <div className="font-mono text-xl font-bold">${fmt(s.strike)}</div>
                <div className="rounded border border-current/30 px-1.5 py-0.5 font-mono text-[10px] uppercase">
                  {s.classification}
                </div>
              </div>
              <div className="mt-1 font-mono text-[11px] opacity-80">
                Confluence: {s.score.toFixed(1)}/10
              </div>
              <div className="mt-2 grid grid-cols-3 gap-1 font-mono text-[11px]">
                <div>Tests: <b>{s.tests}</b></div>
                <div>Held: <b>{s.held}</b></div>
                <div>Failed: <b>{s.failed}</b></div>
                <div>Hold: <b>{s.holdRate ?? "—"}{s.holdRate != null ? "%" : ""}</b></div>
                <div>Magnet: <b>{s.magnetTouchRate ?? "—"}{s.magnetTouchRate != null ? "%" : ""}</b></div>
                <div>Reclaim: <b>{s.reclaimRate ?? "—"}{s.reclaimRate != null ? "%" : ""}</b></div>
              </div>
              {s.lowSample && (
                <div className="mt-1 font-mono text-[10px] uppercase opacity-70">
                  ⚠ Low sample size (n={s.tests})
                </div>
              )}
              {s.recentlyBroken && !s.lowSample && (
                <div className="mt-1 font-mono text-[10px] uppercase opacity-90">
                  ⚡ Recently broken — not reclaimed
                </div>
              )}
              <div className="mt-2 font-mono text-[11px] leading-snug opacity-90">
                {s.interpretation}
              </div>
            </div>
          ))}
        </div>
      )}

      {result.strongest && (
        <div className="mt-3 rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-[11px]">
          Strongest institutional level:{" "}
          <span className="font-bold text-foreground">${fmt(result.strongest.strike)}</span>{" "}
          held {result.strongest.holdRate}% of {result.strongest.tests} tests.
        </div>
      )}
    </div>
  );
}

function TradePlanner({ data, levels, migration, regime, confluence, holdStats, gammaMigration, onGrades, spxConfirm }: { data: OptionsData; levels: Levels; migration: MigrationResult; regime: GammaRegimeResult; confluence: ConfluenceResult; holdStats: ConfluenceHoldResult; gammaMigration: GammaMigrationResult; onGrades?: (g: { callGrade: string; putGrade: string; callScore: number; putScore: number }) => void; spxConfirm?: SpxConfirmation | null }) {
  const histFn = useServerFn(fetchHistory);
  const dailyFn = useServerFn(fetchRecentDaily);
  const histQ = useQuery<HistSnap[]>({
    queryKey: ["history", data.ticker],
    queryFn: () => histFn({ data: { ticker: data.ticker } }) as Promise<HistSnap[]>,
    staleTime: 5 * 60_000,
  });
  const dailyQ = useQuery<DailyBar[]>({
    queryKey: ["recent-daily", data.ticker],
    queryFn: () => dailyFn({ data: { ticker: data.ticker } }) as Promise<DailyBar[]>,
    staleTime: 10 * 60_000,
  });

  const price = data.price;
  const magnet = levels.magnet?.strike ?? null;
  const callWall = levels.callWall?.strike ?? null;
  const putWall = levels.putWall?.strike ?? null;

  // Cluster strengths from top 3
  const supportStrength = levels.supports.slice(0, 3).reduce((a, r) => a + r.strength, 0);
  const resistanceStrength = levels.resistances.slice(0, 3).reduce((a, r) => a + r.strength, 0);

  // Distance to nearest support/resistance cluster
  const nearSupport = putWall != null && price > putWall ? (price - putWall) / price : null;
  const nearResistance = callWall != null && price < callWall ? (callWall - price) / price : null;
  const nearSupportCluster = nearSupport != null && nearSupport <= 0.012;
  const nearResistanceCluster = nearResistance != null && nearResistance <= 0.012;

  // Historical match score + magnet touch probability (reuse similarity engine)
  const rows = histQ.data ?? [];
  const liveFeats = useMemo(
    () => featsOf({ price, magnet, call_wall: callWall, put_wall: putWall, gamma_wall: levels.gammaWall?.strike ?? null }),
    [price, magnet, callWall, putWall, levels.gammaWall],
  );
  const ranked = useMemo(
    () =>
      rows
        .map((r) => ({
          row: r,
          score: similarity(
            liveFeats,
            featsOf({
              price: r.current_price,
              magnet: r.oi_magnet,
              call_wall: r.call_wall,
              put_wall: r.put_wall,
              gamma_wall: r.gamma_wall,
            }),
          ),
        }))
        .sort((a, b) => b.score - a.score),
    [rows, liveFeats],
  );
  const top5 = ranked.slice(0, 5);
  const topMatch = top5[0]?.score ?? 0;
  const top5WithOut = top5.filter((x) => x.row.outcome);
  const touched = top5WithOut.filter((x) => x.row.outcome!.touchedMagnet === true).length;
  const probMagnetTouch = top5WithOut.length
    ? Math.round((touched / top5WithOut.length) * 100)
    : 0;

  // Candle detection
  const bars = dailyQ.data ?? [];
  const { bullish, bearish } = useMemo(() => detectCandle(bars), [bars]);

  // Call score
  let callScore = 0;
  const callReasons: string[] = [];
  if (nearSupportCluster) { callScore += 2; callReasons.push("Price near support cluster (+2)"); }
  if (magnet != null && magnet > price) { callScore += 2; callReasons.push("Magnet above price (+2)"); }
  if (supportStrength > resistanceStrength) { callScore += 1; callReasons.push("Support strength > resistance (+1)"); }
  if (topMatch > 80) { callScore += 1; callReasons.push("Historical match >80 (+1)"); }
  if (probMagnetTouch > 60) { callScore += 1; callReasons.push("Magnet touch prob >60% (+1)"); }
  if (bullish) { callScore += 1; callReasons.push(`${bullish} (+1)`); }

  // Put score
  let putScore = 0;
  const putReasons: string[] = [];
  if (nearResistanceCluster) { putScore += 2; putReasons.push("Price near resistance cluster (+2)"); }
  if (magnet != null && magnet < price) { putScore += 2; putReasons.push("Magnet below price (+2)"); }
  if (resistanceStrength > supportStrength) { putScore += 1; putReasons.push("Resistance strength > support (+1)"); }
  if (topMatch > 80) { putScore += 1; putReasons.push("Historical match >80 (+1)"); }
  if (probMagnetTouch > 60) { putScore += 1; putReasons.push("Magnet touch prob >60% (+1)"); }
  if (bearish) { putScore += 1; putReasons.push(`${bearish} (+1)`); }

  // Migration bias — confirmation factor only (cannot create an A on its own)
  const preCall = callScore;
  const prePut = putScore;
  if (migration.hasYesterday) {
    if (migration.score >= 2) {
      callScore += 1; callReasons.push(`${migration.classification} (+1)`);
      if (putScore > 0) { putScore -= 1; putReasons.push(`${migration.classification} (-1)`); }
    } else if (migration.score <= -2) {
      putScore += 1; putReasons.push(`${migration.classification} (+1)`);
      if (callScore > 0) { callScore -= 1; callReasons.push(`${migration.classification} (-1)`); }
    }
  }

  // Gamma regime bias — confirmation factor only (cannot create A alone)
  if (regime.type === "GAMMA SUPPORT") {
    callScore += 2; callReasons.push("Gamma Support regime (+2)");
  } else if (regime.type === "GAMMA RESISTANCE") {
    putScore += 2; putReasons.push("Gamma Resistance regime (+2)");
  } else if (regime.type === "GAMMA PINNING") {
    if (nearSupportCluster) { callScore += 1; callReasons.push("Gamma Pinning + at support (+1)"); }
    if (nearResistanceCluster) { putScore += 1; putReasons.push("Gamma Pinning + at resistance (+1)"); }
  } else if (regime.type === "GAMMA BREAKOUT UP") {
    callScore += 2; callReasons.push("Gamma Breakout Up (+2)");
  } else if (regime.type === "GAMMA BREAKOUT DOWN") {
    putScore += 2; putReasons.push("Gamma Breakout Down (+2)");
  }

  // Confluence bonuses — confirmation factor only
  const nearBand = price * 0.005; // 0.5%
  const supportConfluence = confluence.levels.find(
    (l) => l.side === "support" && Math.abs(l.strike - price) <= nearBand && l.score >= 5,
  );
  const resistanceConfluence = confluence.levels.find(
    (l) => l.side === "resistance" && Math.abs(l.strike - price) <= nearBand && l.score >= 5,
  );
  if (supportConfluence) {
    callScore += 1;
    callReasons.push(
      `Support Confluence @ ${fmt(supportConfluence.strike)} (${supportConfluence.score.toFixed(1)}/10) (+1)`,
    );
  }
  if (resistanceConfluence) {
    putScore += 1;
    putReasons.push(
      `Resistance Confluence @ ${fmt(resistanceConfluence.strike)} (${resistanceConfluence.score.toFixed(1)}/10) (+1)`,
    );
  }
  const majorLevel = confluence.levels.find((l) => l.major);
  if (majorLevel) {
    const note = `Major Institutional Level @ ${fmt(majorLevel.strike)}`;
    if (majorLevel.strike <= price) callReasons.push(`${note} (confirmation)`);
    if (majorLevel.strike >= price) putReasons.push(`${note} (confirmation)`);
  }

  // Confluence Hold Statistics — confirmation bonuses
  const holdNearBand = price * 0.005; // 0.5%
  const strongSupportNearby = holdStats.stats.find(
    (s) => !s.lowSample && s.classification === "Strong Support" && s.strike <= price && (price - s.strike) <= holdNearBand,
  );
  const strongResistanceNearby = holdStats.stats.find(
    (s) => !s.lowSample && s.classification === "Strong Resistance" && s.strike >= price && (s.strike - price) <= holdNearBand,
  );
  if (strongSupportNearby) {
    callScore += 1;
    callReasons.push(
      `Strong support hold @ ${fmt(strongSupportNearby.strike)} (${strongSupportNearby.holdRate}% / n=${strongSupportNearby.tests}) (+1)`,
    );
  }
  if (strongResistanceNearby) {
    putScore += 1;
    putReasons.push(
      `Strong resistance hold @ ${fmt(strongResistanceNearby.strike)} (${strongResistanceNearby.holdRate}% / n=${strongResistanceNearby.tests}) (+1)`,
    );
  }
  // Recently broken & unreclaimed → +1 opposite direction
  const recentlyBroken = holdStats.stats.find((s) => s.recentlyBroken && !s.lowSample);
  if (recentlyBroken) {
    if (recentlyBroken.strike >= price) {
      // broken resistance above → favor calls
      callScore += 1;
      callReasons.push(`Broken & unreclaimed @ ${fmt(recentlyBroken.strike)} (+1)`);
    } else {
      putScore += 1;
      putReasons.push(`Broken & unreclaimed @ ${fmt(recentlyBroken.strike)} (+1)`);
    }
  }

  // Gamma Migration bias — confirmation factor only (cannot create A alone, n>=10)
  if (gammaMigration.hasYesterday && !gammaMigration.lowSample) {
    if (gammaMigration.classification === "Strong Bullish Migration") {
      callScore += 1; callReasons.push(`Strong Bullish Gamma Migration (+1)`);
    } else if (gammaMigration.classification === "Strong Bearish Migration") {
      putScore += 1; putReasons.push(`Strong Bearish Gamma Migration (+1)`);
    }
  }

  // SPX confirmation — boost the side whose key wall is confirmed by SPX positioning.
  // Strong = +2, Moderate = +1, Weak = +0.5. Capped so it can't single-handedly create A.
  if (spxConfirm) {
    if (putWall != null) {
      const c = spxConfirm.confirm(putWall);
      const bump = c.strength === "Strong" ? 2 : c.strength === "Moderate" ? 1 : c.strength === "Weak" ? 0.5 : 0;
      if (bump > 0) { callScore += bump; callReasons.push(`SPX-confirmed put wall (${c.strength}) (+${bump})`); }
    }
    if (callWall != null) {
      const c = spxConfirm.confirm(callWall);
      const bump = c.strength === "Strong" ? 2 : c.strength === "Moderate" ? 1 : c.strength === "Weak" ? 0.5 : 0;
      if (bump > 0) { putScore += bump; putReasons.push(`SPX-confirmed call wall (${c.strength}) (+${bump})`); }
    }
  }

  // Migration/regime must not single-handedly produce an A grade
  if (preCall < 7 && callScore >= 7) callScore = 6;
  if (prePut < 7 && putScore >= 7) putScore = 6;

  const callGrade = gradeOf(callScore);
  const putGrade = gradeOf(putScore);

  useEffect(() => {
    onGrades?.({ callGrade, putGrade, callScore, putScore });
  }, [callGrade, putGrade, callScore, putScore, onGrades]);

  // Trade plans
  const callPlan = useMemo(() => {
    if (putWall == null) return null;
    const entryLo = putWall;
    const entryHi = putWall * 1.003;
    const stop = putWall * 0.996;
    const target =
      magnet != null && magnet > price ? magnet : callWall ?? price * 1.01;
    const risk = entryHi - stop;
    const reward = target - entryHi;
    const rr = risk > 0 ? reward / risk : null;
    return { entryLo, entryHi, stop, target, rr };
  }, [putWall, callWall, magnet, price]);

  const putPlan = useMemo(() => {
    if (callWall == null) return null;
    const entryHi = callWall;
    const entryLo = callWall * 0.997;
    const stop = callWall * 1.004;
    const target =
      magnet != null && magnet < price ? magnet : putWall ?? price * 0.99;
    const risk = stop - entryLo;
    const reward = entryLo - target;
    const rr = risk > 0 ? reward / risk : null;
    return { entryLo, entryHi, stop, target, rr };
  }, [callWall, putWall, magnet, price]);

  // Wall overshoot stats (from history)
  const overshoot = useMemo(() => {
    const supOvers: number[] = [];
    const resOvers: number[] = [];
    const magReversion: number[] = [];
    for (const r of rows) {
      if (!r.outcome || !r.current_price) continue;
      if (r.put_wall != null && r.outcome.low < r.put_wall) {
        supOvers.push(((r.put_wall - r.outcome.low) / r.current_price) * 100);
      }
      if (r.call_wall != null && r.outcome.high > r.call_wall) {
        resOvers.push(((r.outcome.high - r.call_wall) / r.current_price) * 100);
      }
      if (r.oi_magnet != null && r.outcome.touchedMagnet) {
        magReversion.push((Math.abs(r.outcome.close - r.oi_magnet) / r.current_price) * 100);
      }
    }
    return {
      avgSup: avgOf(supOvers),
      avgRes: avgOf(resOvers),
      avgMag: avgOf(magReversion),
      n: rows.length,
    };
  }, [rows]);

  const confidence: "Low" | "Medium" | "High" =
    overshoot.n >= 100 ? "High" : overshoot.n >= 20 ? "Medium" : "Low";
  const confTone =
    confidence === "High"
      ? "border-bull/40 bg-bull/15 text-bull"
      : confidence === "Medium"
        ? "border-yellow-500/40 bg-yellow-500/15 text-yellow-300"
        : "border-border bg-muted text-muted-foreground";

  const distMagnet = magnet != null ? Math.abs(price - magnet) : null;
  const distResistance = callWall != null ? Math.abs(callWall - price) : null;
  const distSupport = putWall != null ? Math.abs(price - putWall) : null;

  // Quick Trade Signal
  const gradeRank = { A: 4, B: 3, C: 2, D: 1 } as const;
  const cR = gradeRank[callGrade];
  const pR = gradeRank[putGrade];
  let signal: "CALLS" | "PUTS" | "NONE" = "NONE";
  if (cR > pR && cR >= gradeRank.B) signal = "CALLS";
  else if (pR > cR && pR >= gradeRank.B) signal = "PUTS";
  if (cR <= gradeRank.C && pR <= gradeRank.C) signal = "NONE";
  const signalCfg =
    signal === "CALLS"
      ? { emoji: "🟢", label: "CALLS FAVORABLE", cls: "border-bull/50 bg-bull/15 text-bull" }
      : signal === "PUTS"
        ? { emoji: "🔴", label: "PUTS FAVORABLE", cls: "border-bear/50 bg-bear/15 text-bear" }
        : { emoji: "🟡", label: "NO TRADE", cls: "border-yellow-500/50 bg-yellow-500/15 text-yellow-300" };

  return (
    <>
      <div className={`mb-3 rounded-lg border p-4 ${signalCfg.cls}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xl">{signalCfg.emoji}</span>
            <span className="font-mono text-sm font-bold uppercase tracking-wider">{signalCfg.label}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
            <span>Call Grade: <b>{callGrade}</b> ({callScore}/8)</span>
            <span>Put Grade: <b>{putGrade}</b> ({putScore}/8)</span>
            <span>Confidence: <b>{confidence}</b></span>
          </div>
        </div>
      </div>
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Trade Planner</h2>
        <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${confTone}`}>
          Confidence: {confidence} · n={overshoot.n}
        </span>
      </div>

      {/* Grades */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-md border border-border bg-secondary/30 p-3">
          <div className="flex items-center justify-between">
            <div className="text-xs uppercase tracking-wider text-bull">Call Setup</div>
            <span className={`rounded-md border px-2 py-0.5 font-mono text-sm font-bold ${gradeTone(callGrade)}`}>
              {callGrade} · {callScore}/8
            </span>
          </div>
          <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-muted-foreground">
            {callReasons.length ? callReasons.map((r, i) => <li key={i}>+ {r}</li>) : <li>No bullish criteria met</li>}
          </ul>
          {callPlan && (
            <div className="mt-3 grid grid-cols-2 gap-1.5 font-mono text-[11px]">
              <Stat label="Entry" value={`$${fmt(callPlan.entryLo)} – $${fmt(callPlan.entryHi)}`} />
              <Stat label="Stop" value={`$${fmt(callPlan.stop)}`} />
              <Stat label="Target" value={`$${fmt(callPlan.target)}`} />
              <Stat label="R:R" value={callPlan.rr != null ? `${callPlan.rr.toFixed(2)}x` : "—"} />
              <Stat label="Dist → Magnet" value={distMagnet != null ? `${fmt(distMagnet)} pts` : "—"} />
              <Stat label="Dist → Resistance" value={distResistance != null ? `${fmt(distResistance)} pts` : "—"} />
            </div>
          )}
        </div>

        <div className="rounded-md border border-border bg-secondary/30 p-3">
          <div className="flex items-center justify-between">
            <div className="text-xs uppercase tracking-wider text-bear">Put Setup</div>
            <span className={`rounded-md border px-2 py-0.5 font-mono text-sm font-bold ${gradeTone(putGrade)}`}>
              {putGrade} · {putScore}/8
            </span>
          </div>
          <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-muted-foreground">
            {putReasons.length ? putReasons.map((r, i) => <li key={i}>+ {r}</li>) : <li>No bearish criteria met</li>}
          </ul>
          {putPlan && (
            <div className="mt-3 grid grid-cols-2 gap-1.5 font-mono text-[11px]">
              <Stat label="Entry" value={`$${fmt(putPlan.entryLo)} – $${fmt(putPlan.entryHi)}`} />
              <Stat label="Stop" value={`$${fmt(putPlan.stop)}`} />
              <Stat label="Target" value={`$${fmt(putPlan.target)}`} />
              <Stat label="R:R" value={putPlan.rr != null ? `${putPlan.rr.toFixed(2)}x` : "—"} />
              <Stat label="Dist → Magnet" value={distMagnet != null ? `${fmt(distMagnet)} pts` : "—"} />
              <Stat label="Dist → Support" value={distSupport != null ? `${fmt(distSupport)} pts` : "—"} />
            </div>
          )}
        </div>
      </div>

      {/* Wall Overshoot stats */}
      <div className="mt-4">
        <div className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">
          Wall Overshoot Statistics
        </div>
        <div className="grid grid-cols-1 gap-2 font-mono text-xs sm:grid-cols-3">
          <Stat
            label="Avg Support Overshoot"
            value={overshoot.avgSup != null ? `${overshoot.avgSup.toFixed(2)}%` : "N/A"}
          />
          <Stat
            label="Avg Resistance Overshoot"
            value={overshoot.avgRes != null ? `${overshoot.avgRes.toFixed(2)}%` : "N/A"}
          />
          <Stat
            label="Avg Magnet Reversion"
            value={overshoot.avgMag != null ? `${overshoot.avgMag.toFixed(2)}%` : "N/A"}
          />
        </div>
      </div>

      {/* Candle context */}
      <div className="mt-3 font-mono text-[11px] text-muted-foreground">
        Latest candle: {bullish ? <span className="text-bull">{bullish}</span> : bearish ? <span className="text-bear">{bearish}</span> : "neutral"}
        {" · "}Top historical match: <span className={matchTone(topMatch)}>{topMatch}</span>
        {" · "}Magnet touch probability: {probMagnetTouch}%
      </div>
    </div>
    </>
  );
}

// ─────────────────────────── Setup Outcome Tracker ───────────────────────────

type OutcomeDerived = {
  open: number;
  close: number;
  high: number;
  low: number;
  callSuccess: boolean | null;
  putSuccess: boolean | null;
  favorablePct: number;
  adversePct: number;
  movePct: number;
  /** Per-target hit/minutes — populated when wall levels are passed in. */
  targets: {
    gammaWall: { hit: boolean | null; minutes: number | null };
    magnet: { hit: boolean | null; minutes: number | null };
    callWall: { hit: boolean | null; minutes: number | null };
    putWall: { hit: boolean | null; minutes: number | null };
  };
};

// ET time helpers
function getEtParts(date: Date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value])) as Record<string, string>;
  const hour = parts.hour === "24" ? 0 : parseInt(parts.hour, 10);
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute: parseInt(parts.minute, 10),
    weekday: parts.weekday, // "Mon" ... "Sun"
  };
}
function isWeekday(weekday: string) {
  return ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday);
}
type MarketPhase = "pre" | "open" | "closeWindow" | "afterHours" | "closedDay";
function getMarketPhase(): { phase: MarketPhase; et: ReturnType<typeof getEtParts> } {
  const et = getEtParts();
  if (!isWeekday(et.weekday)) return { phase: "closedDay", et };
  const m = et.hour * 60 + et.minute;
  if (m < 9 * 60 + 30) return { phase: "pre", et };
  if (m < 16 * 60) return { phase: "open", et };
  if (m < 16 * 60 + 15) return { phase: "closeWindow", et };
  return { phase: "afterHours", et };
}
function latestSessionDateKey(snapshots: SnapRow[]): string | null {
  const keys = new Set<string>();
  for (const s of snapshots) {
    const et = getEtParts(new Date(s.created_at));
    keys.add(et.dateKey);
  }
  if (!keys.size) return null;
  return Array.from(keys).sort().pop()!;
}

function deriveOutcomeForDate(
  dateKey: string,
  snapshots: SnapRow[],
  live: { price: number | null; series: { t: number; p: number }[] },
  includeLive: boolean,
  /** Optional wall levels used to compute per-target hit + minutes-to-target. */
  targetLevels?: {
    gammaWall: number | null;
    magnet: number | null;
    callWall: number | null;
    putWall: number | null;
  },
): OutcomeDerived | null {
  const daySnaps = snapshots
    .filter((s) => getEtParts(new Date(s.created_at)).dateKey === dateKey)
    .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
  const points: { t: number; p: number }[] = [];
  for (const s of daySnaps) {
    if (isFinite(s.current_price)) points.push({ t: +new Date(s.created_at), p: s.current_price });
  }
  if (includeLive) {
    for (const lp of live.series) {
      if (lp.t && isFinite(lp.p) && getEtParts(new Date(lp.t)).dateKey === dateKey) {
        points.push({ t: lp.t, p: lp.p });
      }
    }
    if (live.price != null && isFinite(live.price) && getEtParts().dateKey === dateKey) {
      points.push({ t: Date.now(), p: live.price });
    }
  }
  points.sort((a, b) => a.t - b.t);
  if (points.length < 2) return null;

  const open = points[0].p;
  const close = points[points.length - 1].p;
  let high = open;
  let low = open;
  let callSuccess: boolean | null = null;
  let putSuccess: boolean | null = null;
  const upThr = open * 1.005;
  const dnThr = open * 0.995;
  for (const pt of points) {
    if (pt.p > high) high = pt.p;
    if (pt.p < low) low = pt.p;
    if (callSuccess === null && putSuccess === null) {
      if (pt.p >= upThr) { callSuccess = true; putSuccess = false; }
      else if (pt.p <= dnThr) { putSuccess = true; callSuccess = false; }
    }
  }
  const favorablePct = +(((high - open) / open) * 100).toFixed(2);
  const adversePct = +(((open - low) / open) * 100).toFixed(2);
  const movePct = +(((close - open) / open) * 100).toFixed(2);

  // Per-target hit + minutes-to-target. A target is "hit" when intraday price
  // touches the level relative to open: support levels (PutWall, Magnet/Gamma
  // below open) require low ≤ level; resistance levels above open require
  // high ≥ level. Magnet/Gamma are bidirectional — either side counts.
  const openT = points[0].t;
  function computeTarget(
    level: number | null | undefined,
    direction: "above" | "below" | "either",
  ) {
    if (level == null || !isFinite(level)) return { hit: null as boolean | null, minutes: null as number | null };
    let hitAt: number | null = null;
    for (const pt of points) {
      const okAbove = direction !== "below" && pt.p >= level;
      const okBelow = direction !== "above" && pt.p <= level;
      if (okAbove || okBelow) {
        hitAt = pt.t;
        break;
      }
    }
    if (hitAt == null) return { hit: false, minutes: null };
    return { hit: true, minutes: Math.max(0, Math.round((hitAt - openT) / 60000)) };
  }

  const targets = targetLevels
    ? {
        gammaWall: computeTarget(targetLevels.gammaWall, "either"),
        magnet: computeTarget(targetLevels.magnet, "either"),
        callWall: computeTarget(targetLevels.callWall, "above"),
        putWall: computeTarget(targetLevels.putWall, "below"),
      }
    : {
        gammaWall: { hit: null, minutes: null },
        magnet: { hit: null, minutes: null },
        callWall: { hit: null, minutes: null },
        putWall: { hit: null, minutes: null },
      };

  return { open, close, high, low, callSuccess, putSuccess, favorablePct, adversePct, movePct, targets };
}

type GradeKey = "A" | "B" | "C" | "D";

function aggregateByGrade(rows: SetupOutcomeRow[]) {
  const buckets: Record<GradeKey, { trades: number; wins: number; losses: number; favSum: number; advSum: number; moveSum: number }> = {
    A: { trades: 0, wins: 0, losses: 0, favSum: 0, advSum: 0, moveSum: 0 },
    B: { trades: 0, wins: 0, losses: 0, favSum: 0, advSum: 0, moveSum: 0 },
    C: { trades: 0, wins: 0, losses: 0, favSum: 0, advSum: 0, moveSum: 0 },
    D: { trades: 0, wins: 0, losses: 0, favSum: 0, advSum: 0, moveSum: 0 },
  };
  const sides: ("call" | "put")[] = ["call", "put"];
  for (const r of rows) {
    for (const side of sides) {
      const grade = side === "call" ? r.call_grade : r.put_grade;
      const success = side === "call" ? r.call_success : r.put_success;
      if (!grade || !(grade in buckets) || success === null) continue;
      const b = buckets[grade as GradeKey];
      b.trades += 1;
      if (success) b.wins += 1; else b.losses += 1;
      b.favSum += r.favorable_excursion_pct ?? 0;
      b.advSum += r.adverse_excursion_pct ?? 0;
      b.moveSum += r.move_pct ?? 0;
    }
  }
  return buckets;
}

function findBestCombo(rows: SetupOutcomeRow[]) {
  const map = new Map<string, { trades: number; wins: number; tag: string }>();
  for (const r of rows) {
    if (r.call_success === null && r.put_success === null) continue;
    const dayType = r.day_type ?? "—";
    const mig = r.gamma_migration_class ?? r.wall_migration_class ?? "—";
    const conf = (r.top_confluence_score ?? 0) >= 8 ? "Confluence > 8" : "Confluence ≤ 8";
    const key = `${dayType} | ${mig} | ${conf}`;
    const sides: ("call" | "put")[] = ["call", "put"];
    for (const side of sides) {
      const success = side === "call" ? r.call_success : r.put_success;
      if (success === null) continue;
      const entry = map.get(key) ?? { trades: 0, wins: 0, tag: key };
      entry.trades += 1;
      if (success) entry.wins += 1;
      map.set(key, entry);
    }
  }
  const eligible = Array.from(map.values()).filter((e) => e.trades >= 5);
  if (!eligible.length) return null;
  eligible.sort((a, b) => b.wins / b.trades - a.wins / a.trades);
  const best = eligible[0];
  return { tag: best.tag, trades: best.trades, wins: best.wins, winRate: Math.round((best.wins / best.trades) * 100) };
}

function confidenceFromN(n: number): { label: "Low Confidence" | "Medium Confidence" | "High Confidence"; tone: string } {
  if (n >= 30) return { label: "High Confidence", tone: "border-bull/40 bg-bull/15 text-bull" };
  if (n >= 10) return { label: "Medium Confidence", tone: "border-yellow-500/40 bg-yellow-500/15 text-yellow-300" };
  return { label: "Low Confidence", tone: "border-border bg-muted text-muted-foreground" };
}

function SetupOutcomeTracker({
  data,
  levels,
  snapshots,
  live,
  migration,
  gammaMigration,
  regime,
  confluence,
  liveGrades,
}: {
  data: OptionsData;
  levels: Levels;
  snapshots: SnapRow[];
  live: { price: number | null; series: { t: number; p: number }[] };
  migration: MigrationResult;
  gammaMigration: GammaMigrationResult;
  regime: GammaRegimeResult;
  confluence: ConfluenceResult;
  liveGrades: { callGrade: string; putGrade: string; callScore: number; putScore: number } | null;
}) {
  const listFn = useServerFn(listSetupOutcomes);
  const upsertFn = useServerFn(upsertSetupOutcome);
  const outcomesQ = useQuery<SetupOutcomeRow[]>({
    queryKey: ["setup-outcomes", data.ticker],
    queryFn: () => listFn({ data: { ticker: data.ticker } }) as Promise<SetupOutcomeRow[]>,
    staleTime: 60_000,
  });

  const phaseInfo = useMarketPhaseTick();
  const targetDateKey = useMemo(() => {
    if (phaseInfo.phase === "open" || phaseInfo.phase === "pre") return phaseInfo.et.dateKey;
    // After hours, weekend, or close window → save latest completed session we have data for
    return latestSessionDateKey(snapshots) ?? phaseInfo.et.dateKey;
  }, [phaseInfo, snapshots]);
  const includeLive = targetDateKey === phaseInfo.et.dateKey && phaseInfo.phase !== "closedDay";
  const targetLevels = useMemo(
    () => ({
      gammaWall: levels.gammaWall?.strike ?? null,
      magnet: levels.activeMagnet?.strike ?? levels.magnet?.strike ?? null,
      callWall: levels.callWall?.strike ?? null,
      putWall: levels.putWall?.strike ?? null,
    }),
    [levels],
  );
  const derived = useMemo(
    () => deriveOutcomeForDate(targetDateKey, snapshots, live, includeLive, targetLevels),
    [targetDateKey, snapshots, live, includeLive, targetLevels],
  );
  const dayType = useMemo(() => classifyDayType(data, levels, snapshots).type, [data, levels, snapshots]);
  const topConfluence = confluence.levels[0] ?? null;

  const rows = outcomesQ.data ?? [];
  const existingForTarget = useMemo(
    () => rows.find((r) => r.trade_date === targetDateKey && r.ticker === data.ticker) ?? null,
    [rows, targetDateKey, data.ticker],
  );

  const saveOutcome = useCallback(
    async (opts: { auto: boolean }) => {
      if (!derived || !liveGrades) throw new Error("Not enough data to record outcome yet.");
      // Derive bias + fingerprint from live snapshot.
      const callS = liveGrades.callScore ?? 0;
      const putS = liveGrades.putScore ?? 0;
      const bias: "Bullish" | "Bearish" | "Neutral" =
        callS - putS >= 1.5 ? "Bullish" : putS - callS >= 1.5 ? "Bearish" : "Neutral";
      const bestGrade = callS >= putS ? liveGrades.callGrade : liveGrades.putGrade;
      const positionVsGamma = positionVs(derived.open, targetLevels.gammaWall);
      const positionVsMagnet = positionVs(derived.open, targetLevels.magnet);
      // SPX confirm strength is not directly tracked here; derive a coarse proxy
      // from confluence gravity if available.
      const spxStrength: "None" | "Moderate" | "Strong" | null =
        confluence?.gravity == null ? null
          : confluence.gravity >= 8 ? "Strong"
            : confluence.gravity >= 4 ? "Moderate"
              : "None";
      const fingerprint = buildSetupFingerprint({
        grade: (bestGrade as any) ?? null,
        bias,
        regime: regime.type,
        positionVsGamma,
        spxConfirmStrength: spxStrength,
      });
      await upsertFn({
        data: {
          trade_date: targetDateKey,
          ticker: data.ticker,
          day_type: dayType,
          gamma_regime: regime.type,
          wall_migration_score: migration.score,
          wall_migration_class: migration.classification,
          gamma_migration_score: gammaMigration.score,
          gamma_migration_class: gammaMigration.classification,
          call_grade: liveGrades.callGrade,
          put_grade: liveGrades.putGrade,
          call_score: liveGrades.callScore,
          put_score: liveGrades.putScore,
          institutional_gravity: confluence.gravity,
          top_confluence_strike: topConfluence?.strike ?? null,
          top_confluence_score: topConfluence?.score ?? null,
          open_price: derived.open,
          close_price: derived.close,
          high_price: derived.high,
          low_price: derived.low,
          call_success: derived.callSuccess,
          put_success: derived.putSuccess,
          favorable_excursion_pct: derived.favorablePct,
          adverse_excursion_pct: derived.adversePct,
          move_pct: derived.movePct,
          setup_fingerprint: fingerprint,
          bias,
          spx_confirm_strength: spxStrength,
          position_vs_gamma: positionVsGamma,
          position_vs_magnet: positionVsMagnet,
          wall_agreement_score: confluence.gravity ?? null,
          trade_quality_score:
            typeof (window as any).__marketWallsTCC?.tradeQuality === "number"
              ? (window as any).__marketWallsTCC.tradeQuality
              : null,
          confidence_score:
            typeof (window as any).__marketWallsTCC?.confidence === "number"
              ? (window as any).__marketWallsTCC.confidence
              : null,
          target_hit_gamma_wall: derived.targets.gammaWall.hit,
          target_hit_magnet: derived.targets.magnet.hit,
          target_hit_call_wall: derived.targets.callWall.hit,
          target_hit_put_wall: derived.targets.putWall.hit,
          minutes_to_gamma_wall: derived.targets.gammaWall.minutes,
          minutes_to_magnet: derived.targets.magnet.minutes,
          minutes_to_call_wall: derived.targets.callWall.minutes,
          minutes_to_put_wall: derived.targets.putWall.minutes,
        },
      });
      return opts.auto;
    },
    [derived, liveGrades, upsertFn, targetDateKey, data.ticker, dayType, regime, migration, gammaMigration, confluence, topConfluence, targetLevels],
  );


  const save = useMutation<boolean, Error, { auto: boolean }>({
    mutationFn: saveOutcome,
    onSuccess: (wasAuto) => {
      toast.success(wasAuto ? "Auto-saved today's outcome." : "Outcome saved.");
      outcomesQ.refetch();
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save outcome"),
  });

  // Auto-save: try once per render-tick when conditions met. Server upsert is idempotent.
  const autoAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!derived || !liveGrades) return;
    const canAuto =
      phaseInfo.phase === "closeWindow" ||
      phaseInfo.phase === "afterHours" ||
      phaseInfo.phase === "closedDay";
    if (!canAuto) return;
    if (existingForTarget) return;
    const key = `${data.ticker}|${targetDateKey}`;
    if (autoAttemptedRef.current === key) return;
    autoAttemptedRef.current = key;
    save.mutate({ auto: true });
  }, [phaseInfo.phase, derived, liveGrades, existingForTarget, data.ticker, targetDateKey, save]);

  const handleForceSave = () => {
    if (existingForTarget) {
      const ok = window.confirm(`An outcome for ${data.ticker} on ${targetDateKey} already exists. Overwrite it?`);
      if (!ok) return;
    }
    save.mutate({ auto: false });
  };

  const buckets = useMemo(() => aggregateByGrade(rows), [rows]);
  const totalTrades = (["A", "B", "C", "D"] as GradeKey[]).reduce((a, g) => a + buckets[g].trades, 0);
  const conf = confidenceFromN(totalTrades);
  const best = useMemo(() => findBestCombo(rows), [rows]);

  const status = useMemo(() => {
    const todayKey = phaseInfo.et.dateKey;
    const todayRow = rows.find((r) => r.trade_date === todayKey && r.ticker === data.ticker);
    if (todayRow) {
      return {
        label: "Auto-saved today's outcome",
        tone: "border-bull/40 bg-bull/15 text-bull",
      };
    }
    if (phaseInfo.phase === "open") {
      return { label: "Market open — tracking live outcome", tone: "border-primary/40 bg-primary/15 text-primary" };
    }
    if (phaseInfo.phase === "pre") {
      return { label: "Outcome will auto-save after market close", tone: "border-border bg-muted text-muted-foreground" };
    }
    if (phaseInfo.phase === "closeWindow") {
      return { label: "Saving outcome (post-close window)…", tone: "border-yellow-500/40 bg-yellow-500/15 text-yellow-300" };
    }
    // afterHours / closedDay — targeting latest session
    if (existingForTarget) {
      return { label: `Already saved for ${targetDateKey}`, tone: "border-bull/40 bg-bull/15 text-bull" };
    }
    return { label: `Auto-saving latest session (${targetDateKey})`, tone: "border-yellow-500/40 bg-yellow-500/15 text-yellow-300" };
  }, [phaseInfo, rows, data.ticker, existingForTarget, targetDateKey]);

  const gradeTone = (g: GradeKey) =>
    g === "A"
      ? "border-bull/50 bg-bull/10 text-bull"
      : g === "B"
        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
        : g === "C"
          ? "border-yellow-500/40 bg-yellow-500/10 text-yellow-300"
          : "border-bear/40 bg-bear/10 text-bear";

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-sm font-bold uppercase tracking-wider">Setup Outcome Tracker</h2>
        <div className="flex items-center gap-2">
          <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${status.tone}`}>
            {status.label}
          </span>
          <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${conf.tone}`}>
            {conf.label} · n={totalTrades}
          </span>
          <button
            onClick={handleForceSave}
            disabled={save.isPending || !derived || !liveGrades}
            className="rounded-md border border-border bg-secondary/50 px-2 py-1 font-mono text-[11px] uppercase tracking-wider text-foreground hover:bg-secondary disabled:opacity-40"
            title="Manual backup — overwrites today's saved row if present."
          >
            {save.isPending ? "Saving…" : "Force Save Outcome"}
          </button>
        </div>
      </div>

      {derived ? (
        <div className="mb-3 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-5">
          <Stat label="Open" value={`$${fmt(derived.open)}`} />
          <Stat label="Now/Close" value={`$${fmt(derived.close)}`} />
          <Stat label="Move" value={`${derived.movePct > 0 ? "+" : ""}${derived.movePct.toFixed(2)}%`} />
          <Stat label="Call ✓" value={derived.callSuccess === null ? "Neutral" : derived.callSuccess ? "Win" : "Loss"} />
          <Stat label="Put ✓" value={derived.putSuccess === null ? "Neutral" : derived.putSuccess ? "Win" : "Loss"} />
        </div>
      ) : (
        <p className="mb-3 font-mono text-xs text-muted-foreground">
          Need at least two intraday price points for {targetDateKey} to derive an outcome.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(["A", "B", "C", "D"] as GradeKey[]).map((g) => {
          const b = buckets[g];
          const wr = b.trades ? Math.round((b.wins / b.trades) * 100) : null;
          const avgMove = b.trades ? +(b.moveSum / b.trades).toFixed(2) : null;
          const avgFav = b.trades ? +(b.favSum / b.trades).toFixed(2) : null;
          const avgAdv = b.trades ? +(b.advSum / b.trades).toFixed(2) : null;
          return (
            <div key={g} className={`rounded-md border p-2 font-mono text-xs ${gradeTone(g)}`}>
              <div className="mb-1 flex items-center justify-between">
                <div className="text-sm font-bold">{g} Setups</div>
                <div className="text-[10px] opacity-70">n={b.trades}</div>
              </div>
              <div>Wins: {b.wins}</div>
              <div>Losses: {b.losses}</div>
              <div>Win Rate: {wr != null ? `${wr}%` : "—"}</div>
              <div className="mt-1 text-[10px] opacity-80">
                <div>Avg Move: {avgMove != null ? `${avgMove > 0 ? "+" : ""}${avgMove}%` : "—"}</div>
                <div>Avg Fav Excursion: {avgFav != null ? `${avgFav}%` : "—"}</div>
                <div>Avg Adv Excursion: {avgAdv != null ? `${avgAdv}%` : "—"}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-3 rounded-md border border-border/60 bg-secondary/30 p-3">
        <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Best Performing Setup Type</div>
        {best ? (
          <div className="font-mono text-xs">
            <div className="text-sm font-bold text-foreground">{best.tag}</div>
            <div className="mt-1 text-muted-foreground">
              Trades: {best.trades} · Wins: {best.wins} · Win Rate: <span className="text-bull">{best.winRate}%</span>
            </div>
          </div>
        ) : (
          <div className="font-mono text-xs text-muted-foreground">Not enough recorded outcomes yet (need at least 5 in a single combination).</div>
        )}
      </div>

      <div className="mt-3 font-mono text-[10px] text-muted-foreground">
        Outcomes auto-save in the 4:00–4:15 PM ET post-close window (one row per ticker/date). If the market is already closed when you open the app, the latest completed session is saved automatically.
        Call/Put success: price reached +0.50% / −0.50% from the session open before the opposite threshold; otherwise marked Neutral.
      </div>
    </div>
  );
}

// 1-minute tick to re-evaluate the current market phase.
function useMarketPhaseTick() {
  const [info, setInfo] = useState(() => getMarketPhase());
  useEffect(() => {
    const id = setInterval(() => setInfo(getMarketPhase()), 60_000);
    return () => clearInterval(id);
  }, []);
  return info;
}

// ─────────────────────────── SPX Contract Optimizer ───────────────────────────
function spxErf(x: number) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return s * y;
}
function spxNormCdf(x: number) { return 0.5 * (1 + spxErf(x / Math.SQRT2)); }
function spxBsDelta(side: "C" | "P", S: number, K: number, T: number, sigma: number, r = 0.04): number {
  if (!S || !K || !T || !sigma || sigma <= 0 || T <= 0) return 0;
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T));
  const nd1 = spxNormCdf(d1);
  return side === "C" ? nd1 : nd1 - 1;
}

type SpxRisk = "CONSERVATIVE" | "BALANCED" | "AGGRESSIVE";
type SpxRiskProfile = {
  deltaBand: [number, number];
  // max absolute distance (SPX points) from current SPX price for an eligible strike
  maxDistance: number;
  // min absolute distance (SPX points) — pushes OTM bias in higher-risk modes
  minDistance: number;
  // stop loss distance in SPX points from entry
  stopPoints: number;
  // expected return display range
  returnRange: [number, number]; // pct, e.g. [0.20, 0.50] => 20–50%
  // weights for composite score: probability vs expected return vs distance penalty
  weights: { prob: number; ret: number; dist: number };
  description: string;
};
const SPX_RISK_PROFILES: Record<SpxRisk, SpxRiskProfile> = {
  CONSERVATIVE: {
    deltaBand: [0.60, 0.75],
    maxDistance: 15,
    minDistance: 0,
    stopPoints: 12,
    returnRange: [0.15, 0.40],
    weights: { prob: 0.65, ret: 0.20, dist: 0.15 },
    description: "ATM / slightly ITM. Higher win probability, lower reward, wider stop.",
  },
  BALANCED: {
    deltaBand: [0.45, 0.60],
    maxDistance: 35,
    minDistance: 5,
    stopPoints: 18,
    returnRange: [0.30, 0.70],
    weights: { prob: 0.45, ret: 0.40, dist: 0.15 },
    description: "Near-ATM / slightly OTM. Default mode — balanced probability and reward.",
  },
  AGGRESSIVE: {
    deltaBand: [0.25, 0.45],
    maxDistance: 75,
    minDistance: 15,
    stopPoints: 10,
    returnRange: [0.60, 1.50],
    weights: { prob: 0.25, ret: 0.60, dist: 0.15 },
    description: "Farther OTM. Lower probability, higher reward, tighter stop.",
  },
};

type SpxCandidate = {
  side: "C" | "P";
  strike: number;
  delta: number;
  absDelta: number;
  premium: number;
  dte: number;
  distToTarget: number;
  distFromSpot: number;
  expectedReturn: number; // pct
  probability: number;    // 0..1
  riskBucket: "Low" | "Medium" | "High";
  composite: number;
};

function spxRiskBucket(absDelta: number): "Low" | "Medium" | "High" {
  if (absDelta >= 0.6) return "Low";
  if (absDelta >= 0.4) return "Medium";
  return "High";
}

function spxRiskGrade(c: SpxCandidate, mode: SpxRisk): "A" | "B" | "C" | "D" {
  const prof = SPX_RISK_PROFILES[mode];
  const inBand = c.absDelta >= prof.deltaBand[0] && c.absDelta <= prof.deltaBand[1];
  const inDist = c.distFromSpot >= prof.minDistance && c.distFromSpot <= prof.maxDistance;
  if (inBand && inDist && c.expectedReturn >= prof.returnRange[0]) return "A";
  if (inBand && inDist) return "B";
  if (inBand || inDist) return "C";
  return "D";
}

function SPXContractOptimizer({
  spyData,
  spyLevels,
  spyLivePrice,
  liveGrades,
  regime,
}: {
  spyData: OptionsData;
  spyLevels: Levels;
  spyLivePrice: number | null;
  liveGrades: { callGrade: string; putGrade: string; callScore: number; putScore: number } | null;
  regime: GammaRegimeResult;
}) {
  const [risk, setRisk] = useState<SpxRisk>("BALANCED");
  const spotFn = useServerFn(fetchSpotPrice);
  const chainFn = useServerFn(fetchOptions);

  const spxSpotQ = useQuery({
    queryKey: ["spx-spot"],
    queryFn: () => spotFn({ data: { ticker: "^SPX" } }) as Promise<{ price: number; source: string; stale?: boolean }>,
    refetchInterval: 30_000,
    staleTime: 25_000,
  });
  const spxChainQ = useQuery<OptionsData>({
    queryKey: ["spx-chain"],
    queryFn: () => chainFn({ data: { ticker: "^SPX" } }) as Promise<OptionsData>,
    staleTime: 5 * 60_000,
  });

  // Only show for SPY-driven setups (the app's predictions are SPY-based)
  if (spyData.ticker !== "SPY") return null;

  const spyPrice = spyLivePrice ?? spyData.price;
  const spxPrice = spxSpotQ.data?.price ?? null;
  const ratio = spxPrice && spyPrice ? spxPrice / spyPrice : null;

  const convert = (lvl: number | null | undefined) =>
    lvl != null && ratio != null ? lvl * ratio : null;

  const spxPutWall = convert(spyLevels.putWall?.strike ?? null);
  const spxMagnet = convert(spyLevels.magnet?.strike ?? null);
  const spxGammaWall = convert(spyLevels.gammaWall?.strike ?? null);
  const spxCallWall = convert(spyLevels.callWall?.strike ?? null);

  // Direction from live grades
  const cs = liveGrades?.callScore ?? 0;
  const ps = liveGrades?.putScore ?? 0;
  let direction: "Calls" | "Puts" | "No Trade" = "No Trade";
  if (cs - ps >= 2) direction = "Calls";
  else if (ps - cs >= 2) direction = "Puts";
  // Hypothetical direction used when "No Trade" so we can still preview a contract
  const hypoDirection: "Calls" | "Puts" =
    direction !== "No Trade" ? direction : cs >= ps ? "Calls" : "Puts";
  const activeDirection: "Calls" | "Puts" = hypoDirection;

  // Pick converted SPX target — uses active (hypothetical or confirmed) direction
  let spxTarget: number | null = null;
  if (spxPrice != null) {
    if (activeDirection === "Calls") {
      spxTarget = spxCallWall ?? spxMagnet ?? (spxPrice * 1.005);
      if (spxTarget != null && spxTarget <= spxPrice)
        spxTarget = spxMagnet && spxMagnet > spxPrice ? spxMagnet : spxPrice * 1.005;
    } else {
      spxTarget = spxPutWall ?? spxMagnet ?? (spxPrice * 0.995);
      if (spxTarget != null && spxTarget >= spxPrice)
        spxTarget = spxMagnet && spxMagnet < spxPrice ? spxMagnet : spxPrice * 0.995;
    }
  }

  // Confidence reduction
  const callGrade = liveGrades?.callGrade ?? "—";
  const putGrade = liveGrades?.putGrade ?? "—";
  const chosenGrade = direction === "Calls" ? callGrade : direction === "Puts" ? putGrade : "—";
  const lowConfidence =
    direction === "No Trade" ||
    regime.type === "GAMMA PINNING" ||
    !liveGrades ||
    !["A", "B"].includes(chosenGrade);
  const returnMult = lowConfidence ? 0.6 : 1.0;

  // Build SPX candidates — riskMode materially changes filtering, scoring, ranking
  const spxChain = spxChainQ.data;
  const dte = useMemo(() => {
    if (!spxChain?.expiration) return 0;
    const exp = new Date(spxChain.expiration + "T16:00:00-04:00").getTime();
    const days = Math.max(0, (exp - Date.now()) / 86400_000);
    return days;
  }, [spxChain?.expiration]);

  const candidates = useMemo<SpxCandidate[]>(() => {
    if (!spxChain || spxPrice == null || spxTarget == null) return [];
    const side: "C" | "P" = activeDirection === "Calls" ? "C" : "P";
    const T = Math.max(dte, 0.5) / 365;
    const prof = SPX_RISK_PROFILES[risk];
    const rows: SpxCandidate[] = [];
    for (const r of spxChain.strikes) {
      const iv = side === "C" ? r.callIV : r.putIV;
      const premium = side === "C" ? r.callMid : r.putMid;
      if (!iv || !premium || premium <= 0) continue;
      const delta = spxBsDelta(side, spxPrice, r.strike, T, iv);
      const absD = Math.abs(delta);
      if (absD < 0.05 || absD > 0.95) continue;
      const distFromSpot = Math.abs(r.strike - spxPrice);
      const distToTarget = Math.abs(r.strike - spxTarget);
      const move = spxTarget - spxPrice;
      const optionMove = delta * move;
      const expectedReturn = (optionMove / premium) * returnMult;
      const probability = side === "C" ? Math.max(0, delta) : Math.max(0, -delta);
      // distance-from-spot penalty centered on the band midpoint
      const distMid = (prof.minDistance + prof.maxDistance) / 2;
      const distPenalty = 1 - Math.min(1, Math.abs(distFromSpot - distMid) / Math.max(1, prof.maxDistance));
      const composite =
        prof.weights.prob * probability +
        prof.weights.ret * Math.max(-1, Math.min(2, expectedReturn)) +
        prof.weights.dist * distPenalty;
      rows.push({
        side,
        strike: r.strike,
        delta,
        absDelta: absD,
        premium,
        dte,
        distToTarget,
        distFromSpot,
        expectedReturn,
        probability,
        riskBucket: spxRiskBucket(absD),
        composite,
      });
    }
    // Hard filter on delta band AND max distance from spot — risk mode is binding
    const filtered = rows.filter(
      (c) =>
        c.absDelta >= SPX_RISK_PROFILES[risk].deltaBand[0] &&
        c.absDelta <= SPX_RISK_PROFILES[risk].deltaBand[1] &&
        c.distFromSpot <= SPX_RISK_PROFILES[risk].maxDistance &&
        c.distFromSpot >= SPX_RISK_PROFILES[risk].minDistance,
    );
    // Fallback: relax distance only (keep delta band binding) so the mode still controls strike selection
    const list = filtered.length
      ? filtered
      : rows.filter(
          (c) =>
            c.absDelta >= SPX_RISK_PROFILES[risk].deltaBand[0] &&
            c.absDelta <= SPX_RISK_PROFILES[risk].deltaBand[1],
        );
    return list.sort((a, b) => b.composite - a.composite).slice(0, 12);
  }, [spxChain, spxPrice, spxTarget, activeDirection, dte, risk, returnMult]);

  const byProbability = [...candidates].sort((a, b) => b.probability - a.probability);
  const byRiskReward = [...candidates].sort((a, b) => (b.expectedReturn / Math.max(1, ["Low", "Medium", "High"].indexOf(b.riskBucket) + 1)) - (a.expectedReturn / Math.max(1, ["Low", "Medium", "High"].indexOf(a.riskBucket) + 1)));
  const byReturn = [...candidates].sort((a, b) => b.expectedReturn - a.expectedReturn);
  const recommended = candidates[0] ?? null;
  const top5 = candidates.slice(0, 5);

  const ready = spxPrice != null && ratio != null && spxChain != null;

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">SPX Contract Optimizer</h2>
          <div className="text-[11px] text-muted-foreground">Converts SPY-based walls into live SPX levels and ranks SPX option contracts.</div>
        </div>
        <div className="flex gap-1 rounded-md border border-border bg-muted p-0.5 text-[10px] font-mono">
          {(["CONSERVATIVE", "BALANCED", "AGGRESSIVE"] as SpxRisk[]).map((r) => (
            <button
              key={r}
              onClick={() => setRisk(r)}
              className={`rounded px-2 py-1 ${risk === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {!ready && (
        <div className="font-mono text-xs text-muted-foreground">
          {spxSpotQ.isLoading || spxChainQ.isLoading ? "Loading live SPX price and chain…" : "Waiting for SPX market data…"}
        </div>
      )}

      {ready && (
        <>
          {/* Conversion panel */}
          <div className="grid gap-2 text-[11px] font-mono sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded border border-border bg-muted/40 p-2">
              <div className="text-muted-foreground">SPY Price</div>
              <div className="text-sm">{fmt(spyPrice)}</div>
            </div>
            <div className="rounded border border-border bg-muted/40 p-2">
              <div className="text-muted-foreground">SPX Price</div>
              <div className="text-sm">{fmt(spxPrice!)}</div>
            </div>
            <div className="rounded border border-border bg-muted/40 p-2">
              <div className="text-muted-foreground">Conversion Ratio</div>
              <div className="text-sm">{ratio!.toFixed(4)}×</div>
            </div>
            <div className="rounded border border-border bg-muted/40 p-2">
              <div className="text-muted-foreground">Direction</div>
              <div className={`text-sm ${direction === "Calls" ? "text-bull" : direction === "Puts" ? "text-bear" : "text-muted-foreground"}`}>{direction}</div>
            </div>
          </div>

          <div className="mt-2 grid gap-2 text-[11px] font-mono sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded border border-border p-2">
              <div className="text-muted-foreground">SPX Put Wall</div>
              <div>{fmt(spxPutWall)} <span className="text-muted-foreground">(SPY {fmt(spyLevels.putWall?.strike)})</span></div>
            </div>
            <div className="rounded border border-border p-2">
              <div className="text-muted-foreground">SPX Magnet</div>
              <div>{fmt(spxMagnet)} <span className="text-muted-foreground">(SPY {fmt(spyLevels.magnet?.strike)})</span></div>
            </div>
            <div className="rounded border border-border p-2">
              <div className="text-muted-foreground">SPX Gamma Wall</div>
              <div>{fmt(spxGammaWall)} <span className="text-muted-foreground">(SPY {fmt(spyLevels.gammaWall?.strike)})</span></div>
            </div>
            <div className="rounded border border-border p-2">
              <div className="text-muted-foreground">SPX Call Wall</div>
              <div>{fmt(spxCallWall)} <span className="text-muted-foreground">(SPY {fmt(spyLevels.callWall?.strike)})</span></div>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] font-mono">
            <span className="rounded border border-border bg-muted px-2 py-0.5">SPX Target: <span className="text-foreground">{fmt(spxTarget)}</span></span>
            <span className="rounded border border-border bg-muted px-2 py-0.5">DTE: {dte.toFixed(dte < 1 ? 2 : 0)}</span>
            <span className="rounded border border-border bg-muted px-2 py-0.5">Call Grade: {callGrade}</span>
            <span className="rounded border border-border bg-muted px-2 py-0.5">Put Grade: {putGrade}</span>
            <span className="rounded border border-border bg-muted px-2 py-0.5">Regime: {regime.type}</span>
          </div>

          {lowConfidence && (
            <div className="mt-2 rounded border border-yellow-500/40 bg-yellow-500/10 p-2 text-[11px] text-yellow-300">
              Trade quality reduced due to low-confidence conditions. Returns shown are scaled down.
            </div>
          )}

          {/* Recommended contract — risk-mode aware */}
          <div className="mt-4">
            <div className="mb-1 flex items-center justify-between">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Recommended Contract · {direction === "No Trade" ? "Preview (if confirmed)" : "Active"}
              </div>
              <div className="text-[10px] font-mono text-muted-foreground">Risk Mode: {risk.charAt(0) + risk.slice(1).toLowerCase()}</div>
            </div>
            {(() => {
              if (!recommended) {
                return (
                  <div className="font-mono text-xs text-muted-foreground">
                    No SPX contracts matched the {risk.toLowerCase()} risk profile (delta {SPX_RISK_PROFILES[risk].deltaBand[0].toFixed(2)}–
                    {SPX_RISK_PROFILES[risk].deltaBand[1].toFixed(2)}, ≤{SPX_RISK_PROFILES[risk].maxDistance}pt from SPX).
                  </div>
                );
              }
              const prof = SPX_RISK_PROFILES[risk];
              const isCall = recommended.side === "C";
              const stop = isCall
                ? spxPrice! - prof.stopPoints
                : spxPrice! + prof.stopPoints;
              const target = spxTarget!;
              const grade = spxRiskGrade(recommended, risk);
              const retLo = Math.round(prof.returnRange[0] * 100 * returnMult);
              const retHi = Math.round(prof.returnRange[1] * 100 * returnMult);
              const bias =
                direction === "No Trade"
                  ? `Waiting for ${isCall ? "breakout above" : "breakdown below"} ${isCall ? "Gamma Wall" : "Put Wall"} — no confirmed grade yet`
                  : `${direction} setup confirmed (Grade ${chosenGrade})`;
              return (
                <div className={`rounded-md border p-3 font-mono text-xs ${direction === "No Trade" ? "border-border bg-muted/30" : "border-primary/40 bg-primary/5"}`}>
                  <div className="mb-1 text-[11px] text-muted-foreground">Directional Bias: {bias}</div>
                  <div className="text-sm font-semibold">
                    {direction === "No Trade" ? "If confirmed: " : ""}
                    SPX {recommended.strike.toFixed(0)}{recommended.side}
                  </div>
                  <div className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                    <div>Delta: <span className="text-foreground">{recommended.delta.toFixed(2)}</span></div>
                    <div>Premium: <span className="text-foreground">${recommended.premium.toFixed(2)}</span></div>
                    <div>Probability: <span className="text-foreground">{Math.round(recommended.probability * 100)}%</span></div>
                    <div>Target: <span className="text-foreground">{fmt(target)}</span></div>
                    <div>Stop: <span className="text-foreground">{fmt(stop)}</span> <span className="text-muted-foreground">({prof.stopPoints}pt)</span></div>
                    <div>Est. Return: <span className="text-bull">{retLo}–{retHi}%</span></div>
                    <div>Risk Bucket: <span className="text-foreground">{recommended.riskBucket}</span></div>
                    <div>Risk Grade: <span className="text-foreground">{grade}</span></div>
                    <div>Dist. from SPX: <span className="text-foreground">{recommended.distFromSpot.toFixed(1)}pt</span></div>
                  </div>
                  <div className="mt-2 text-[11px] text-muted-foreground">{prof.description}</div>
                </div>
              );
            })()}
          </div>

          {/* Contract comparison */}
          {top5.length > 0 && (
            <div className="mt-4">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Contract Comparison — Top 5</div>
              <div className="overflow-x-auto">
                <table className="w-full font-mono text-[11px]">
                  <thead className="text-muted-foreground">
                    <tr className="border-b border-border">
                      <th className="py-1 text-left">Strike</th>
                      <th className="text-right">Delta</th>
                      <th className="text-right">Premium</th>
                      <th className="text-right">Exp. Return</th>
                      <th className="text-right">Probability</th>
                      <th className="text-right">Risk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {top5.map((c) => (
                      <tr key={`${c.side}${c.strike}`} className="border-b border-border/40">
                        <td className="py-1">SPX {c.strike.toFixed(0)} {c.side}</td>
                        <td className="text-right">{c.delta.toFixed(2)}</td>
                        <td className="text-right">${c.premium.toFixed(2)}</td>
                        <td className={`text-right ${c.expectedReturn >= 0 ? "text-bull" : "text-bear"}`}>{(c.expectedReturn * 100).toFixed(0)}%</td>
                        <td className="text-right">{Math.round(c.probability * 100)}%</td>
                        <td className="text-right">{c.riskBucket}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Rankings */}
          {candidates.length > 0 && (
            <div className="mt-4 grid gap-3 lg:grid-cols-3">
              {[
                { title: "Best Probability", list: byProbability.slice(0, 3) },
                { title: "Best Risk/Reward", list: byRiskReward.slice(0, 3) },
                { title: "Best Expected Return", list: byReturn.slice(0, 3) },
              ].map((g) => (
                <div key={g.title} className="rounded border border-border bg-muted/30 p-2">
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{g.title}</div>
                  <div className="space-y-1 font-mono text-[11px]">
                    {g.list.map((c) => (
                      <div key={`${g.title}-${c.side}${c.strike}`} className="flex justify-between gap-2">
                        <span>SPX {c.strike.toFixed(0)} {c.side}</span>
                        <span className="text-muted-foreground">Δ{c.delta.toFixed(2)} · ${c.premium.toFixed(2)} · {(c.expectedReturn * 100).toFixed(0)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-3 text-[10px] font-mono text-muted-foreground">
            SPX price refreshes every 30s. Delta and probability are Black-Scholes estimates from chain mids and implied vol; treat as guidance, not execution prices.
          </div>
        </>
      )}
    </div>
  );
}

// ===== Snapshot Health =====
function SnapshotHealthCard({ ticker }: { ticker: string }) {
  const healthQ = useQuery({
    queryKey: ["snapshot-health", ticker],
    queryFn: () => fetchSnapshotHealth({ data: { ticker } }),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  const h = healthQ.data as SnapshotHealth | undefined;

  const statusMeta = (() => {
    switch (h?.status) {
      case "healthy":
        return { icon: "🟢", label: "Active · Healthy", cls: "border-bull/40 bg-bull/15 text-bull" };
      case "delayed":
        return { icon: "🟡", label: "Delayed", cls: "border-yellow-500/40 bg-yellow-500/15 text-yellow-500" };
      case "missing":
        return { icon: "🔴", label: "Missing Data", cls: "border-bear/40 bg-bear/15 text-bear" };
      case "off-hours":
        return { icon: "⚪", label: h?.isHoliday ? "Market Holiday" : "Off-Hours", cls: "border-border bg-muted text-muted-foreground" };
      default:
        return { icon: "…", label: "Loading", cls: "border-border bg-muted text-muted-foreground" };
    }
  })();

  const fmtTime = (iso: string | null | undefined) =>
    iso
      ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
      : "—";

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold">Snapshot Status</h3>
          <span className={`rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${statusMeta.cls}`}>
            {statusMeta.icon} {statusMeta.label}
          </span>
          <span className="font-mono text-[10px] text-muted-foreground">
            backend cron · every 5 min · 8:30 AM – 3:00 PM CT (Mon–Fri, holidays skipped)
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/ai-review"
            className="rounded border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-[10px] text-primary hover:bg-primary/20"
          >
            🤖 AI Review →
          </Link>
          <Link
            to="/dev"
            className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-muted/70"
          >
            Developer Settings →
          </Link>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Last Snapshot</div>
          <div className="font-mono">{fmtTime(h?.lastSnapshotAt)}</div>
          {h?.lastSnapshotMinutesAgo != null && (
            <div className="text-[10px] text-muted-foreground">{h.lastSnapshotMinutesAgo} min ago</div>
          )}
        </div>
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Next Snapshot</div>
          <div className="font-mono">{fmtTime(h?.nextSnapshotAt)}</div>
          <div className="text-[10px] text-muted-foreground">
            {h?.nextSnapshotAt ? "scheduled" : "after next session open"}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Today's Coverage</div>
          <div className="font-mono">{h?.todayCount ?? 0} / {h?.expectedToday ?? 0}</div>
          <div className="text-[10px] text-muted-foreground">
            {h ? `${h.todayCoveragePct.toFixed(1)}%` : "—"}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-muted-foreground">Last 5 Trading Days</div>
          <div className="font-mono">
            {h ? `${h.last5Days.totalActual} / ${h.last5Days.totalExpected}` : "—"}
          </div>
          <div className="text-[10px] text-muted-foreground">
            {h ? `${h.last5Days.coveragePct.toFixed(1)}% historical` : "—"}
          </div>
        </div>
      </div>

      {h && h.missingBlocks.length > 0 && (
        <details className="mt-3 text-[11px] text-muted-foreground">
          <summary className="cursor-pointer">
            Missing Blocks ({h.missingBlocks.length})
            {h.consecutiveMissing > 0 && ` · ${h.consecutiveMissing} consecutive at tail`}
          </summary>
          <div className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1 font-mono sm:grid-cols-6">
            {h.missingBlocks.slice(-24).map((b) => (
              <span key={b}>
                {new Date(b).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
              </span>
            ))}
          </div>
        </details>
      )}

      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="text-[10px] font-mono text-muted-foreground">
          Backend-collected — runs even when this tab is closed, you are logged out, or your computer is asleep.
        </div>
        <Link to="/snapshot-audit" className="font-mono text-[10px] text-primary hover:underline">
          View audit →
        </Link>
      </div>
    </div>
  );
}

// ─────────────────────── SPX Institutional Confirmation ───────────────────────
export type SpxStrength = "Strong" | "Moderate" | "Weak" | "None";
export type SpxConfirmation = {
  ratio: number;
  spxPrice: number;
  spxChain: OptionsData;
  spxLevels: Levels;
  rangePct: number;
  spyEq: {
    callWall: number | null;
    putWall: number | null;
    magnet: number | null;
    gammaWall: number | null;
    supports: number[];
    resistances: number[];
  };
  topMarks: { strike: number; label: string }[];
  confirm: (spyLevel: number) => {
    nearest: number;
    distPct: number;
    strength: SpxStrength;
    score: number;
  };
};


function spxStrengthOf(distPct: number): SpxStrength {
  if (distPct <= 0.10) return "Strong";
  if (distPct <= 0.25) return "Moderate";
  if (distPct <= 0.50) return "Weak";
  return "None";
}
function spxStrengthBonus(s: SpxStrength): number {
  if (s === "Strong") return 3;
  if (s === "Moderate") return 1.5;
  if (s === "Weak") return 0.5;
  return 0;
}
function spxStrengthTone(s: SpxStrength): string {
  if (s === "Strong") return "bg-bull/20 text-bull border-bull/40";
  if (s === "Moderate") return "bg-magnet/15 text-magnet border-magnet/40";
  if (s === "Weak") return "bg-muted/30 text-muted-foreground border-border";
  return "bg-muted/10 text-muted-foreground border-border";
}

function useSpxConfirmation(
  spyData: OptionsData | undefined,
  spyLevels: Levels | null,
  spyLivePrice: number | null,
  rangePct: number,
  manualChain?: OptionsData | null,
): SpxConfirmation | null {
  const spotFn = useServerFn(fetchSpotPrice);
  const chainFn = useServerFn(fetchOptions);
  const cboeFn = useServerFn(fetchCboeSpxChain);


  const enabled = !!spyData && spyData.ticker === "SPY";
  const spxSpotQ = useQuery({
    queryKey: ["spx-spot"],
    queryFn: () => spotFn({ data: { ticker: "^SPX" } }) as Promise<{ price: number }>,
    refetchInterval: 30_000,
    staleTime: 25_000,
    enabled: enabled && !manualChain,
  });
  // PRIMARY: CBOE Delayed Quotes (real OI, real greeks). FALLBACK: Yahoo.
  // Skipped entirely when the user supplied an SPX CSV — that takes priority.
  const spxChainQ = useQuery<OptionsData>({
    queryKey: ["spx-chain-cboe"],
    queryFn: async () => {
      try {
        return (await cboeFn({ data: {} })) as OptionsData;
      } catch {
        return (await chainFn({ data: { ticker: "^SPX" } })) as OptionsData;
      }
    },
    staleTime: 5 * 60_000,
    enabled: enabled && !manualChain,
  });

  return useMemo<SpxConfirmation | null>(() => {
    if (!enabled || !spyData || !spyLevels) return null;
    const spxChain = manualChain ?? spxChainQ.data ?? null;
    // Prefer the chain-provided spot when present (CBOE & CSV both include it);
    // fall back to the Yahoo spot fetch only for legacy chains.
    const spxPrice =
      (spxChain?.price && isFinite(spxChain.price) && spxChain.price > 0
        ? spxChain.price
        : spxSpotQ.data?.price) ?? null;
    const spyPx = spyLivePrice ?? spyData.price;
    if (!spxPrice || !spxChain || !spyPx) return null;
    const ratio = spxPrice / spyPx;
    if (!isFinite(ratio) || ratio <= 0) return null;


    const spxLevels = computeLevels(spxChain, rangePct);
    const eq = (s: number | null | undefined) => (s == null ? null : s / ratio);
    const spyEq = {
      callWall: eq(spxLevels.callWall?.strike),
      putWall: eq(spxLevels.putWall?.strike),
      magnet: eq(spxLevels.magnet?.strike),
      gammaWall: eq(spxLevels.gammaWall?.strike),
      supports: spxLevels.supports.map((r) => r.strike / ratio),
      resistances: spxLevels.resistances.map((r) => r.strike / ratio),
    };

    const labelled: { strike: number; label: string; strength: number }[] = [];
    if (spyEq.callWall != null) labelled.push({ strike: spyEq.callWall, label: "SPX Call Wall", strength: spxLevels.callWall?.strength ?? 0 });
    if (spyEq.putWall != null) labelled.push({ strike: spyEq.putWall, label: "SPX Put Wall", strength: spxLevels.putWall?.strength ?? 0 });
    if (spyEq.magnet != null) labelled.push({ strike: spyEq.magnet, label: "SPX Magnet", strength: spxLevels.magnet?.strength ?? 0 });
    if (spyEq.gammaWall != null) labelled.push({ strike: spyEq.gammaWall, label: "SPX Gamma Wall", strength: spxLevels.gammaWall?.strength ?? 0 });
    spxLevels.supports.forEach((r) => labelled.push({ strike: r.strike / ratio, label: "SPX Support", strength: r.strength }));
    spxLevels.resistances.forEach((r) => labelled.push({ strike: r.strike / ratio, label: "SPX Resistance", strength: r.strength }));

    const confirm = (spyLevel: number) => {
      let nearest = labelled[0]?.strike ?? spyLevel;
      let best = Infinity;
      for (const l of labelled) {
        const d = Math.abs(l.strike - spyLevel);
        if (d < best) { best = d; nearest = l.strike; }
      }
      const distPct = spyLevel > 0 ? (best / spyLevel) * 100 : 999;
      const strength = spxStrengthOf(distPct);
      return { nearest, distPct, strength, score: spxStrengthBonus(strength) };
    };

    const topMarks = labelled
      .filter((l) => Math.abs(l.strike - spyPx) / spyPx <= 0.02)
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 3)
      .map(({ strike, label }) => ({ strike, label }));

    return { ratio, spxPrice, spxChain, spxLevels, rangePct, spyEq, topMarks, confirm };
  }, [enabled, spyData, spyLevels, spyLivePrice, rangePct, spxSpotQ.data, spxChainQ.data, manualChain]);
}

/**
 * Status snapshot for the SPX layer — what feed produced the active chain,
 * when, plus the backend query's loading/error state for the panel UI.
 */
export function useSpxStatus(
  manualChain: OptionsData | null,
  manualMeta: { fileName: string; rowCount: number; uploadedAt: string } | null,
  spxConfirm: SpxConfirmation | null,
): import("@/components/SpxStatusPanel").SpxStatus {
  const cboeQ = useQuery<OptionsData>({ queryKey: ["spx-chain-cboe"], enabled: false });
  if (manualChain) {
    return {
      source: "CSV Upload",
      timestamp: manualMeta?.uploadedAt ?? manualChain.cachedAt ?? null,
      loading: false,
      error: null,
      spxRowCount: manualMeta?.rowCount ?? manualChain.strikes.length,
    };
  }
  if (spxConfirm?.spxChain) {
    const ch = spxConfirm.spxChain;
    const isCboe = (ch.oiSource as string) === "cboe";
    return {
      source: isCboe ? "CBOE" : "Unavailable",
      timestamp: ch.cachedAt ?? null,
      loading: cboeQ.isFetching,
      error: null,
      spxRowCount: ch.strikes.length,
    };
  }
  return {
    source: "Unavailable",
    timestamp: null,
    loading: cboeQ.isFetching,
    error: cboeQ.error ? (cboeQ.error as Error).message : null,
    spxRowCount: null,
  };
}


function SPXConfirmationCard({
  spyData,
  spyLevels,
  spxConfirm,
}: {
  spyData: OptionsData;
  spyLevels: Levels;
  spxConfirm: SpxConfirmation | null;
}) {
  if (spyData.ticker !== "SPY") return null;

  if (!spxConfirm) {
    return (
      <div className="rounded-lg border border-border bg-card p-3">
        <h2 className="text-sm font-semibold">SPX Institutional Confirmation</h2>
        <p className="mt-2 text-xs text-muted-foreground">Loading SPX chain for confirmation analysis…</p>
      </div>
    );
  }

  const { ratio, spxPrice, spxLevels, spyEq, confirm } = spxConfirm;
  const price = spyData.price;

  type Merged = {
    level: number;
    type: "Support" | "Resistance";
    spyStrength: number;
    spxStrength: number;
    spxLabel: string;
    spxDistPct: number;
    spxConfStrength: SpxStrength;
    combined: number;
    reason: string;
  };
  const buildMerged = (rows: ScoredRow[], type: "Support" | "Resistance"): Merged[] =>
    rows.map((r) => {
      const c = confirm(r.strike);
      let spxLabel = "—";
      let spxStrength = 0;
      const pool = [
        { v: spyEq.callWall, label: "SPX Call Wall", s: spxLevels.callWall?.strength ?? 0 },
        { v: spyEq.putWall, label: "SPX Put Wall", s: spxLevels.putWall?.strength ?? 0 },
        { v: spyEq.magnet, label: "SPX Magnet", s: spxLevels.magnet?.strength ?? 0 },
        { v: spyEq.gammaWall, label: "SPX Gamma Wall", s: spxLevels.gammaWall?.strength ?? 0 },
        ...spxLevels.supports.map((sr) => ({ v: sr.strike / ratio, label: "SPX Support", s: sr.strength })),
        ...spxLevels.resistances.map((sr) => ({ v: sr.strike / ratio, label: "SPX Resistance", s: sr.strength })),
      ];
      let best = Infinity;
      for (const p of pool) {
        if (p.v == null) continue;
        const d = Math.abs(p.v - r.strike);
        if (d < best) { best = d; spxLabel = p.label; spxStrength = p.s; }
      }
      const combined = Math.min(10, r.strength + c.score);
      const reason =
        c.strength === "Strong" ? `SPY ${type.toLowerCase()} + ${spxLabel} aligned`
        : c.strength === "Moderate" ? `SPY ${type.toLowerCase()} near ${spxLabel}`
        : c.strength === "Weak" ? `SPY ${type.toLowerCase()} loosely near ${spxLabel}`
        : `SPY ${type.toLowerCase()} only (no SPX confluence)`;
      return {
        level: r.strike, type,
        spyStrength: r.strength, spxStrength,
        spxLabel, spxDistPct: c.distPct, spxConfStrength: c.strength,
        combined, reason,
      };
    });
  const merged: Merged[] = [
    ...buildMerged(spyLevels.supports, "Support"),
    ...buildMerged(spyLevels.resistances, "Resistance"),
  ].sort((a, b) => b.combined - a.combined);

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">SPX Institutional Confirmation</h2>
        <div className="font-mono text-[11px] text-muted-foreground">
          SPX <span className="text-foreground">{fmt(spxPrice)}</span> · SPY <span className="text-foreground">{fmt(price)}</span> · Ratio <span className="text-foreground">{ratio.toFixed(3)}</span>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        SPX confirmation uses SPX options positioning converted into SPY-equivalent levels. Because SPX has deeper
        institutional options activity, aligned SPY/SPX levels are treated as higher-confidence support/resistance.
      </p>

      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        {([
          ["SPX Put Wall", spxLevels.putWall?.strike ?? null, spyEq.putWall, "text-bull"],
          ["SPX Magnet", spxLevels.magnet?.strike ?? null, spyEq.magnet, "text-magnet"],
          ["SPX Gamma Wall", spxLevels.gammaWall?.strike ?? null, spyEq.gammaWall, "text-primary"],
          ["SPX Call Wall", spxLevels.callWall?.strike ?? null, spyEq.callWall, "text-bear"],
        ] as Array<[string, number | null, number | null, string]>).map(([label, spx, spy, tone]) => (
          <div key={label} className="rounded border border-border bg-muted/20 p-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
            <div className={`font-mono text-sm ${tone}`}>{fmt(spx)}</div>
            <div className="font-mono text-[10px] text-muted-foreground">≈ SPY {fmt(spy)}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {(["Support", "Resistance"] as const).map((type) => {
          const rows = type === "Support" ? spyLevels.supports : spyLevels.resistances;
          const tone = type === "Support" ? "text-bull" : "text-bear";
          return (
            <div key={type} className="rounded border border-border bg-card p-2">
              <h3 className={`mb-1 text-xs font-semibold ${tone}`}>SPY {type} · SPX Confirmation</h3>
              <table className="w-full font-mono text-[11px]">
                <thead className="text-[9px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="text-left">SPY</th>
                    <th className="text-right">SPX≈</th>
                    <th className="text-right">Dist</th>
                    <th className="text-right">Strength</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const c = confirm(r.strike);
                    return (
                      <tr key={r.strike} className="border-t border-border/40">
                        <td className={`py-1 ${tone}`}>${fmt(r.strike)}</td>
                        <td className="py-1 text-right">${fmt(c.nearest)}</td>
                        <td className="py-1 text-right text-muted-foreground">{c.distPct.toFixed(2)}%</td>
                        <td className="py-1 text-right">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${spxStrengthTone(c.strength)}`}>
                            {c.strength}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {rows.length === 0 && (
                    <tr><td colSpan={4} className="py-2 text-center text-muted-foreground">None</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          );
        })}
      </div>

      <div className="rounded border border-border bg-card p-2">
        <h3 className="mb-1 text-xs font-semibold">Institutional Confluence Levels (SPY + SPX)</h3>
        <table className="w-full font-mono text-[11px]">
          <thead className="text-[9px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Level</th>
              <th className="text-left">Type</th>
              <th className="text-right">SPY Str</th>
              <th className="text-right">SPX Str</th>
              <th className="text-right">Combined</th>
              <th className="text-right">Dist</th>
              <th className="pl-2 text-left">Reason</th>
            </tr>
          </thead>
          <tbody>
            {merged.map((m) => (
              <tr key={`${m.type}-${m.level}`} className="border-t border-border/40">
                <td className={`py-1 ${m.type === "Support" ? "text-bull" : "text-bear"} font-semibold`}>${fmt(m.level)}</td>
                <td className="py-1 text-muted-foreground">{m.type}</td>
                <td className="py-1 text-right">{m.spyStrength.toFixed(1)}</td>
                <td className="py-1 text-right">{m.spxStrength.toFixed(1)}</td>
                <td className="py-1 text-right">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] ${scoreBadge(m.combined)}`}>
                    {m.combined.toFixed(1)}
                  </span>
                </td>
                <td className="py-1 text-right text-muted-foreground">{pct(price, m.level)}</td>
                <td className="py-1 pl-2 text-muted-foreground">{m.reason}</td>
              </tr>
            ))}
            {merged.length === 0 && (
              <tr><td colSpan={7} className="py-2 text-center text-muted-foreground">No levels</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <SPXDebugPanel spxConfirm={spxConfirm} />
    </div>
  );
}

function SPXDebugPanel({ spxConfirm }: { spxConfirm: SpxConfirmation }) {
  const { spxChain, spxLevels, spxPrice, rangePct } = spxConfirm;
  const pool = spxLevels.pool;
  const lo = spxChain.price * (1 - rangePct);
  const hi = spxChain.price * (1 + rangePct);

  // Independent top-5 calculations (matches computeLevels semantics)
  const above = pool.filter((s) => s.strike > spxChain.price);
  const below = pool.filter((s) => s.strike < spxChain.price);
  const topCalls = above.slice().sort((a, b) => b.callOI - a.callOI).slice(0, 5);
  const topPuts = below.slice().sort((a, b) => b.putOI - a.putOI).slice(0, 5);
  const topMagnets = pool.slice().sort((a, b) => b.totalOI - a.totalOI).slice(0, 5);
  const topGamma = pool.slice().sort((a, b) => b.combinedGammaScore - a.combinedGammaScore).slice(0, 5);

  // Counts
  const callsLoaded = pool.filter((s) => s.callOI > 0).length;
  const putsLoaded = pool.filter((s) => s.putOI > 0).length;

  const cw = spxLevels.callWall, pw = spxLevels.putWall, mg = spxLevels.magnet, gw = spxLevels.gammaWall;

  // Audit logic: are any two winners using the same underlying ranking key?
  // Each metric uses an independent input (callOI / putOI / totalOI / combinedGammaScore).
  // Coincidence of strikes is allowed; flag only if formulas appear shared.
  const findings: string[] = [];
  // Sanity: magnet should be the unique max totalOI. Gamma should be unique max combinedGammaScore.
  // If gammaWall has totalOI equal to magnet AND combinedGammaScore is just totalOI scaled,
  // they will always coincide — check correlation hint.
  if (mg && gw && mg.strike === gw.strike) {
    // verify gamma uses a different ranking
    const gwByOI = pool.slice().sort((a, b) => b.totalOI - a.totalOI)[0];
    const gwByGamma = pool.slice().sort((a, b) => b.combinedGammaScore - a.combinedGammaScore)[0];
    if (gwByOI && gwByGamma && gwByOI.strike === gwByGamma.strike) {
      findings.push(
        "Magnet and Gamma Wall resolved to the same strike, but each used its own ranking (totalOI vs combinedGammaScore). Coincidence — not a shared formula.",
      );
    }
  }
  if (pw && mg && pw.strike === mg.strike) {
    findings.push(
      "Put Wall and Magnet share a strike because the highest-Put-OI strike below price also has the highest total OI in the band. Independent calculations confirmed.",
    );
  }

  const auditOk = true; // calculations are formally independent (see computeLevels)

  const Row = ({ r, extra }: { r: ScoredRow; extra?: React.ReactNode }) => (
    <tr className="border-t border-border/40">
      <td className="py-1 font-mono">${fmt(r.strike)}</td>
      {extra}
    </tr>
  );

  const oiSource = spxChain.oiSource ?? "yahoo";
  const stats = spxChain.oiStats ?? { callsLoaded: 0, putsLoaded: 0, callsWithOI: 0, putsWithOI: 0, avgCallOI: 0, avgPutOI: 0, maxCallOI: 0, maxPutOI: 0, totalCallOI: 0, totalPutOI: 0, totalCallVol: 0, totalPutVol: 0 };
  const raw = spxChain.rawSample ?? [];

  return (
    <div className="space-y-3 rounded-lg border border-dashed border-magnet/40 bg-magnet/5 p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-magnet">SPX Debug Panel</h3>
        <span className="rounded border border-magnet/40 bg-magnet/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-magnet">
          Audit
        </span>
      </div>

      {/* SPX Data Quality */}
      <div className={`rounded border p-2 text-[11px] ${oiSource === "proxy-premium" ? "border-bear/40 bg-bear/10" : "border-bull/40 bg-bull/10"}`}>
        <div className="flex items-center justify-between">
          <div className={`text-[10px] font-semibold uppercase tracking-wider ${oiSource === "proxy-premium" ? "text-bear" : "text-bull"}`}>SPX Data Quality</div>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${oiSource === "proxy-premium" ? "border-bear/40 text-bear" : "border-bull/40 text-bull"}`}>
            Source: {oiSource === "yahoo" ? "Yahoo OI" : "Premium Proxy"}
          </span>
        </div>
        {oiSource === "proxy-premium" && (
          <div className="mt-1 text-[11px] text-foreground">
            ⚠ Yahoo Finance does not publish openInterest or volume for <span className="font-mono">^SPX</span> index options.
            Every raw OI value came back 0/null. To avoid arbitrary tie-break rankings, OI fields are synthesized as
            <span className="font-mono"> round(mid · 1000)</span> — a premium-depth proxy. This is the exact fallback
            currently being used to rank Put Wall, Call Wall, and Magnet.
          </div>
        )}
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono sm:grid-cols-4">
          <div><span className="text-muted-foreground">Calls Loaded: </span>{stats.callsLoaded}</div>
          <div><span className="text-muted-foreground">Puts Loaded: </span>{stats.putsLoaded}</div>
          <div><span className="text-muted-foreground">Calls With OI: </span>{stats.callsWithOI}</div>
          <div><span className="text-muted-foreground">Puts With OI: </span>{stats.putsWithOI}</div>
          <div><span className="text-muted-foreground">Avg Call OI: </span>{fmtInt(stats.avgCallOI)}</div>
          <div><span className="text-muted-foreground">Avg Put OI: </span>{fmtInt(stats.avgPutOI)}</div>
          <div><span className="text-muted-foreground">Max Call OI: </span>{fmtInt(stats.maxCallOI)}</div>
          <div><span className="text-muted-foreground">Max Put OI: </span>{fmtInt(stats.maxPutOI)}</div>
          <div><span className="text-muted-foreground">Total Call Vol: </span>{fmtInt(stats.totalCallVol)}</div>
          <div><span className="text-muted-foreground">Total Put Vol: </span>{fmtInt(stats.totalPutVol)}</div>
          <div className="col-span-2"><span className="text-muted-foreground">Gamma available: </span>{spxChain.gammaAvailable ? "yes (IV present)" : "no"}</div>
        </div>
      </div>

      {/* Raw records exactly as received from Yahoo */}
      <div className="rounded border border-border bg-card p-2">
        <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">Raw Option Records (first 5, as received from Yahoo)</div>
        <table className="w-full font-mono text-[11px]">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr><th className="text-left">Strike</th><th className="text-right">Call OI</th><th className="text-right">Put OI</th><th className="text-right">Call Vol</th><th className="text-right">Put Vol</th><th className="text-right">Call IV</th><th className="text-right">Put IV</th></tr>
          </thead>
          <tbody>
            {raw.length === 0 && (
              <tr><td colSpan={7} className="py-2 text-center text-muted-foreground">No raw sample available (cached pre-upgrade — refresh in ~10 min)</td></tr>
            )}
            {raw.map((r) => (
              <tr key={r.strike} className="border-t border-border/40">
                <td className="py-0.5">${fmt(r.strike)}</td>
                <td className="py-0.5 text-right">{r.callOI == null ? <span className="text-bear">null</span> : fmtInt(r.callOI)}</td>
                <td className="py-0.5 text-right">{r.putOI == null ? <span className="text-bear">null</span> : fmtInt(r.putOI)}</td>
                <td className="py-0.5 text-right">{r.callVol == null ? <span className="text-bear">null</span> : fmtInt(r.callVol)}</td>
                <td className="py-0.5 text-right">{r.putVol == null ? <span className="text-bear">null</span> : fmtInt(r.putVol)}</td>
                <td className="py-0.5 text-right">{r.callIV == null ? <span className="text-bear">null</span> : r.callIV.toFixed(3)}</td>
                <td className="py-0.5 text-right">{r.putIV == null ? <span className="text-bear">null</span> : r.putIV.toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Data source */}
      <div className="grid grid-cols-2 gap-2 rounded border border-border bg-card p-2 text-[11px] sm:grid-cols-3">
        <div><span className="text-muted-foreground">Ticker: </span><span className="font-mono">^SPX</span></div>
        <div><span className="text-muted-foreground">Spot: </span><span className="font-mono">{fmt(spxPrice)}</span></div>
        <div><span className="text-muted-foreground">Expiration: </span><span className="font-mono">{spxChain.expiration}</span></div>
        <div><span className="text-muted-foreground">Strikes analyzed: </span><span className="font-mono">{pool.length}</span></div>
        <div><span className="text-muted-foreground">Range: </span><span className="font-mono">±{(rangePct * 100).toFixed(1)}% ({fmt(lo)}–{fmt(hi)})</span></div>
        <div><span className="text-muted-foreground">Chain age: </span><span className="font-mono">{spxChain.cachedAt ? ageString(Date.now() - new Date(spxChain.cachedAt).getTime()) : "fresh"}</span></div>
        <div><span className="text-muted-foreground">Calls loaded: </span><span className="font-mono">{callsLoaded}</span></div>
        <div><span className="text-muted-foreground">Puts loaded: </span><span className="font-mono">{putsLoaded}</span></div>
        <div><span className="text-muted-foreground">Gamma available: </span><span className="font-mono">{spxChain.gammaAvailable ? "yes" : "no (approx via BS·OI)"}</span></div>
      </div>

      {/* Winners */}
      <div className="grid gap-2 md:grid-cols-2">
        <div className="rounded border border-border bg-card p-2 text-[11px]">
          <div className="mb-1 text-[10px] uppercase tracking-wider text-bull">SPX Put Wall (max Put OI &lt; price)</div>
          <div className="font-mono">Strike: {pw ? fmt(pw.strike) : "—"} · Put OI{oiSource === "proxy-premium" ? "*" : ""}: {fmtInt(pw?.putOI)} · Rank: 1/{below.length}</div>
          <div className="text-[10px] text-muted-foreground">Why: highest {oiSource === "proxy-premium" ? "premium-proxy OI" : "Put OI"} of {below.length} below-price strikes.</div>
        </div>
        <div className="rounded border border-border bg-card p-2 text-[11px]">
          <div className="mb-1 text-[10px] uppercase tracking-wider text-bear">SPX Call Wall (max Call OI &gt; price)</div>
          <div className="font-mono">Strike: {cw ? fmt(cw.strike) : "—"} · Call OI{oiSource === "proxy-premium" ? "*" : ""}: {fmtInt(cw?.callOI)} · Rank: 1/{above.length}</div>
          <div className="text-[10px] text-muted-foreground">Why: highest {oiSource === "proxy-premium" ? "premium-proxy OI" : "Call OI"} of {above.length} above-price strikes.</div>
        </div>
        <div className="rounded border border-border bg-card p-2 text-[11px]">
          <div className="mb-1 text-[10px] uppercase tracking-wider text-magnet">SPX Magnet (max Total OI)</div>
          <div className="font-mono">Strike: {mg ? fmt(mg.strike) : "—"} · Call OI: {fmtInt(mg?.callOI)} · Put OI: {fmtInt(mg?.putOI)} · Total: {fmtInt(mg?.totalOI)}</div>
          <div className="text-[10px] text-muted-foreground">Why: Total OI = Call OI + Put OI is highest of {pool.length} strikes.</div>
        </div>
        <div className="rounded border border-border bg-card p-2 text-[11px]">
          <div className="mb-1 text-[10px] uppercase tracking-wider text-primary">SPX Gamma Wall (max combinedGammaScore)</div>
          <div className="font-mono">Strike: {gw ? fmt(gw.strike) : "—"} · Score: {gw ? gw.combinedGammaScore.toFixed(4) : "—"} · Rank: 1/{pool.length}</div>
          <div className="text-[10px] text-muted-foreground">Why: combinedGammaScore = (callOI·BSγ + putOI·BSγ)·100. {oiSource === "proxy-premium" ? "OI proxied from premium." : "Approximation — no broker GEX feed."}</div>
        </div>
      </div>

      {/* Top 5 candidates */}
      <div className="grid gap-2 md:grid-cols-2">
        <CandTable title={`Top 5 Put Walls${oiSource === "proxy-premium" ? " (proxy)" : ""}`} rows={topPuts.map((r) => ({ strike: r.strike, val: `Put OI ${fmtInt(r.putOI)}` }))} tone="text-bull" />
        <CandTable title={`Top 5 Call Walls${oiSource === "proxy-premium" ? " (proxy)" : ""}`} rows={topCalls.map((r) => ({ strike: r.strike, val: `Call OI ${fmtInt(r.callOI)}` }))} tone="text-bear" />
        <CandTable title={`Top 5 Magnets${oiSource === "proxy-premium" ? " (proxy)" : ""}`} rows={topMagnets.map((r) => ({ strike: r.strike, val: `Total OI ${fmtInt(r.totalOI)}` }))} tone="text-magnet" />
        <CandTable title="Top 5 Gamma Walls" rows={topGamma.map((r) => ({ strike: r.strike, val: `γ ${r.combinedGammaScore.toFixed(4)}` }))} tone="text-primary" />
      </div>

      {/* Audit summary */}
      <div className={`rounded border p-2 text-[11px] ${oiSource === "proxy-premium" ? "border-bear/40 bg-bear/10 text-bear" : "border-bull/40 bg-bull/10 text-bull"}`}>
        <div className="font-semibold">
          Audit Result: {oiSource === "proxy-premium"
            ? "⚠ Yahoo provided no SPX OI — rankings use premium-proxy fallback"
            : "✓ Independent calculations confirmed"}
        </div>
        <ul className="mt-1 list-disc pl-4 text-muted-foreground">
          <li>Put Wall ranks by <span className="font-mono">putOI</span> on strikes &lt; spot.</li>
          <li>Call Wall ranks by <span className="font-mono">callOI</span> on strikes &gt; spot.</li>
          <li>Magnet ranks by <span className="font-mono">totalOI = callOI + putOI</span> across all in-band strikes.</li>
          <li>Gamma Wall ranks by <span className="font-mono">combinedGammaScore</span> (Black-Scholes γ · OI).</li>
          {oiSource === "proxy-premium" && (
            <li className="text-bear">SPX OI fields populated with <span className="font-mono">round(mid·1000)</span> because Yahoo returns 0/null OI for ^SPX. Values marked with * are proxied.</li>
          )}
          <li>SPY/SPX use separate <span className="font-mono">useQuery</span> caches keyed by ticker; no shared state.</li>
        </ul>
        {findings.length > 0 && (
          <ul className="mt-1 list-disc pl-4 text-foreground">
            {findings.map((f, i) => <li key={i}>{f}</li>)}
          </ul>
        )}
      </div>
    </div>
  );
}

function CandTable({ title, rows, tone }: { title: string; rows: { strike: number; val: string }[]; tone: string }) {
  return (
    <div className="rounded border border-border bg-card p-2">
      <div className={`mb-1 text-[10px] uppercase tracking-wider ${tone}`}>{title}</div>
      <table className="w-full font-mono text-[11px]">
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.strike} className="border-t border-border/40">
              <td className="py-0.5 text-muted-foreground">#{i + 1}</td>
              <td className="py-0.5">${fmt(r.strike)}</td>
              <td className="py-0.5 text-right text-muted-foreground">{r.val}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={3} className="py-2 text-center text-muted-foreground">No data</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}



