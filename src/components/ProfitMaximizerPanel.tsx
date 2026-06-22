// Profit Maximizer Panel v3.5 — Dual-Side Engine
// Always scans BOTH calls and puts, scores each side, and chooses the final
// trade independent of the TCC bias side. Surfaces a Bias/Pull conflict
// notice when Market Bias and Directional Pull disagree, and lets pull
// strength override bias when materially stronger.

import { useEffect, useMemo, useState } from "react";
import {
  optimizeContracts,
  type RawContract,
  type ContractPick,
  type OptimizerOutput,
} from "@/lib/contract-optimizer-v2";

type SpxChainLike = {
  expiration: string;
  strikes: Array<{
    strike: number;
    callMid: number;
    putMid: number;
    callIV?: number;
    putIV?: number;
  }>;
};

type Dir = "Bullish" | "Bearish" | "Neutral";

export type ProfitMaximizerInputs = {
  /** TCC bias side hint (C/P/null). Used only as input to the decision layer. */
  side: "C" | "P" | null;
  spxPrice: number | null;
  /** Best Call target (SPY). When null, falls back to spyPrice for the call side. */
  spyTargetCall?: number | null;
  /** Best Put target (SPY). When null, falls back to spyPrice for the put side. */
  spyTargetPut?: number | null;
  /** Back-compat single target used when call/put targets aren't supplied. */
  spyTarget: number | null;
  spyPrice: number | null;
  ratio: number | null;
  spxChain: SpxChainLike | null;
  regime: string | null;
  confidence: number;
  targetHitRate?: number | null;
  avgOvershootPct?: number | null;
  nextSpyWallBeyondTarget?: number | null;
  // ── v3.5 decision-layer inputs ─────────────────────────────────────────────
  marketBias?: Dir | null;
  directionalPull?: {
    direction: Dir;
    strength: number; // 0..10
    target: number | null;
  } | null;
  wallAgreementScore?: number | null; // 0..100
  gammaHitRatePct?: number | null;
  magnetHitRatePct?: number | null;
};

const BUDGET_KEY = "tradeBudgetUsd";
const BUDGET_PRESETS = [250, 500, 1000, 2500, 5000];
const DEFAULT_BUDGET = 500;
const PROB_MODEL_VERSION = "v2.2";
const MAX_PROBABILITY = 0.9;
const MAX_CONFIDENCE = 0.9;
const MIN_PROBABILITY = 0.1;
const LOTTERY_THRESHOLD = 0.5;
/** Score difference required to commit to one side; below = WAIT. */
const DECISION_THRESHOLD = 5;

function fmt(n: number, d = 2): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}
function pct(n: number, d = 0): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;
}
function dollars(n: number): string {
  return `$${Math.round(n).toLocaleString()}`;
}
function daysUntil(iso: string): number {
  if (!iso) return 1;
  const exp = new Date(iso + "T16:00:00-04:00").getTime();
  return Math.max(1, Math.ceil((exp - Date.now()) / 86400000));
}

function buildRawContracts(
  chain: SpxChainLike,
  side: "C" | "P",
  spxPrice: number,
): RawContract[] {
  const out: RawContract[] = [];
  for (const r of chain.strikes) {
    const mid = side === "C" ? r.callMid : r.putMid;
    if (!mid || mid <= 0) continue;
    if (side === "P" && r.strike > spxPrice + 50) continue;
    if (side === "C" && r.strike < spxPrice - 50) continue;
    out.push({
      strike: r.strike,
      side,
      mid,
      iv: side === "C" ? r.callIV : r.putIV,
      expiration: chain.expiration,
    });
  }
  return out;
}

function loadBudget(): number {
  if (typeof window === "undefined") return DEFAULT_BUDGET;
  const raw = window.localStorage.getItem(BUDGET_KEY);
  const n = raw ? parseFloat(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUDGET;
}

type RejectCat =
  | "roi"
  | "probability"
  | "quality"
  | "target"
  | "estZero"
  | "lottery"
  | "premium";

type Scored = {
  pick: ContractPick;
  distance: number;
  distanceMoves: number;
  probabilityV2: number;
  evScore: number;
  qualityScore: number;
  qualityGrade: "A" | "B" | "C" | "D";
  lottery: boolean;
  rejected: boolean;
  rejectionReasons: string[];
  rejectionCategories: RejectCat[];
};

function gradeOf(q: number): "A" | "B" | "C" | "D" {
  if (q >= 90) return "A";
  if (q >= 75) return "B";
  if (q >= 60) return "C";
  return "D";
}

function score(
  pick: ContractPick,
  ctx: {
    targetPrice: number;
    expectedMove: number;
    regimeConf: number;
    historicalHit: number | null;
  },
): Scored {
  const reasons: string[] = [];
  const cats: RejectCat[] = [];
  const add = (cat: RejectCat, msg: string) => {
    reasons.push(msg);
    if (!cats.includes(cat)) cats.push(cat);
  };
  const distance = Math.abs(pick.contract.strike - ctx.targetPrice);
  const expMove = Math.max(1, ctx.expectedMove);
  const distanceMoves = distance / expMove;
  const premium = pick.currentPremium;
  const estTarget = pick.estimatedPremiumAtTarget;

  const proximityProb = Math.max(0, Math.min(1, pick.probabilityScore));
  const regime = Math.max(0, Math.min(MAX_CONFIDENCE, ctx.regimeConf));
  const hist = ctx.historicalHit != null ? Math.max(0, Math.min(1, ctx.historicalHit)) : null;
  let probV2 = proximityProb * 0.55 + regime * 0.3;
  if (hist != null) probV2 = probV2 * 0.75 + hist * 0.25;
  if (distanceMoves > 1) probV2 *= Math.max(0.1, 1 / (distanceMoves * distanceMoves));
  probV2 = Math.max(0, Math.min(MAX_PROBABILITY, probV2));

  if (estTarget <= premium) add("roi", `est@target $${estTarget.toFixed(2)} ≤ entry $${premium.toFixed(2)}`);
  if (pick.expectedRoi <= 0) add("roi", `ROI ${(pick.expectedRoi * 100).toFixed(0)}% ≤ 0`);
  if (distanceMoves > 3) add("target", `${distanceMoves.toFixed(1)}× move from target`);
  if (probV2 < MIN_PROBABILITY) add("probability", `prob ${(probV2 * 100).toFixed(0)}% < ${(MIN_PROBABILITY * 100).toFixed(0)}%`);
  if (estTarget < 0.05) add("estZero", "est@target ≈ $0");
  if (premium < 0.1) add("premium", "premium < $0.10");

  const lottery = premium < LOTTERY_THRESHOLD;
  if (lottery && probV2 < 0.15) add("lottery", `lottery (prem $${premium.toFixed(2)}, prob ${(probV2 * 100).toFixed(0)}%)`);

  const roiPct = pick.expectedRoi * 100;
  let evScore = roiPct * probV2;

  const probComp = (probV2 / MAX_PROBABILITY) * 40;
  const distComp = Math.max(0, 1 - Math.min(1, distanceMoves / 2)) * 20;
  const liquidityComp = premium >= 1.0 ? 15 : premium >= 0.5 ? 10 : premium >= 0.25 ? 5 : 0;
  const histComp = hist != null ? hist * 10 : 5;
  const regimeComp = regime * 15;
  let qualityScore = probComp + distComp + liquidityComp + histComp + regimeComp;
  if (lottery) {
    qualityScore -= 25;
    evScore *= 0.35;
  }
  qualityScore = Math.max(0, Math.min(100, Math.round(qualityScore)));
  const qualityGrade = gradeOf(qualityScore);
  if (qualityGrade === "D") add("quality", `quality D (${qualityScore})`);

  return {
    pick,
    distance,
    distanceMoves,
    probabilityV2: probV2,
    evScore,
    qualityScore,
    qualityGrade,
    lottery,
    rejected: reasons.length > 0,
    rejectionReasons: reasons,
    rejectionCategories: cats,
  };
}

// ----------------------------------------------------------------------------
// Per-side runner — runs the optimizer + scoring for a single side.
// ----------------------------------------------------------------------------

type SideDiagnostics = {
  scanned: number;
  rejected: number;
  positiveRoi: number;
  rejectedByRoi: number;
  rejectedByProbability: number;
  rejectedByQuality: number;
  rejectedByTarget: number;
  rejectedByBudget: number;
  rejectedByOther: number;
  rejectedSamples: Array<{
    label: string;
    premium: number;
    estTarget: number;
    roiPct: number;
    probPct: number;
    quality: string;
    primary: RejectCat | "budget" | "ok";
    reasons: string[];
  }>;
};

type SideResult = {
  side: "C" | "P";
  opt: OptimizerOutput;
  spxTarget: number;
  dte: number;
  expectedMove: number;
  scored: Scored[];
  valid: Scored[];
  affordable: Scored[];
  cheapest: Scored | null;
  recommended: Scored | null;
  bestRoi: Scored | null;
  bestBalanced: Scored | null;
  bestAffordable: Scored | null;
  diagnostics: SideDiagnostics;
};

function runSide(args: {
  side: "C" | "P";
  spxPrice: number;
  spyPrice: number;
  spyTarget: number;
  ratio: number;
  chain: SpxChainLike;
  confidence: number;
  historicalHit: number | null;
  effectiveBudget: number;
}): SideResult | null {
  const { side, spxPrice, spyPrice, spyTarget, ratio, chain, confidence, historicalHit, effectiveBudget } = args;
  const spxTarget = spxPrice + (spyTarget - spyPrice) * ratio;
  const dte = daysUntil(chain.expiration);
  const expectedMove = Math.max(1, Math.abs(spxTarget - spxPrice));
  const contracts = buildRawContracts(chain, side, spxPrice);
  if (contracts.length === 0) return null;
  const opt = optimizeContracts({
    side,
    spot: spxPrice,
    targetPrice: spxTarget,
    expectedMove,
    probability: Math.max(0.1, Math.min(MAX_PROBABILITY, confidence / 100)),
    daysToExpiration: dte,
    contracts,
  });
  const regimeConf = Math.max(0, Math.min(MAX_CONFIDENCE, confidence / 100));
  const scored = opt.ranked.map((p) =>
    score(p, { targetPrice: spxTarget, expectedMove, regimeConf, historicalHit }),
  );
  const valid = scored.filter((s) => !s.rejected);
  const cheapest = scored.length
    ? [...scored].sort((a, b) => a.pick.currentPremium - b.pick.currentPremium)[0]
    : null;
  const affordable =
    effectiveBudget === Infinity
      ? valid.slice()
      : valid.filter((s) => s.pick.currentPremium * 100 <= effectiveBudget);
  const byRoi = [...affordable].sort((a, b) => b.pick.expectedRoi - a.pick.expectedRoi);
  const byBalanced = [...affordable].sort(
    (a, b) => b.evScore * (b.qualityScore / 100) - a.evScore * (a.qualityScore / 100),
  );
  const byAfford = [...affordable].sort(
    (a, b) => b.qualityScore - a.qualityScore || b.evScore - a.evScore,
  );
  const bestRoi = byRoi[0] ?? null;
  const bestBalanced = byBalanced[0] ?? bestRoi;
  const bestAffordable = byAfford[0] ?? bestRoi;
  const recommended = bestBalanced ?? bestRoi;

  // Diagnostics
  const positiveRoi = scored.filter((s) => s.pick.expectedRoi > 0).length;
  const has = (s: Scored, c: RejectCat) => s.rejectionCategories.includes(c);
  const rejectedByRoi = scored.filter((s) => has(s, "roi") || has(s, "estZero")).length;
  const rejectedByProbability = scored.filter((s) => has(s, "probability")).length;
  const rejectedByQuality = scored.filter((s) => has(s, "quality") || has(s, "lottery")).length;
  const rejectedByTarget = scored.filter((s) => has(s, "target")).length;
  const rejectedByBudget =
    effectiveBudget === Infinity
      ? 0
      : valid.filter((s) => s.pick.currentPremium * 100 > effectiveBudget).length;
  const rejectedCount = scored.filter((s) => s.rejected).length;
  const rejectedByOther = scored.filter((s) => s.rejected && s.rejectionCategories.length === 0).length;

  // Sort rejected list for sampling: cheapest first, then closest to target
  const overBudgetSet = new Set(
    effectiveBudget === Infinity
      ? []
      : valid.filter((s) => s.pick.currentPremium * 100 > effectiveBudget),
  );
  const rejectedAll: Array<{ s: Scored; primary: RejectCat | "budget" | "ok" }> = [];
  for (const s of scored) {
    if (s.rejected) {
      const primary = (s.rejectionCategories[0] ?? "ok") as RejectCat | "ok";
      rejectedAll.push({ s, primary });
    } else if (overBudgetSet.has(s)) {
      rejectedAll.push({ s, primary: "budget" });
    }
  }
  rejectedAll.sort((a, b) => a.s.distanceMoves - b.s.distanceMoves);
  const rejectedSamples = rejectedAll.slice(0, 10).map(({ s, primary }) => ({
    label: `${s.pick.contract.strike.toFixed(0)}${side}`,
    premium: s.pick.currentPremium,
    estTarget: s.pick.estimatedPremiumAtTarget,
    roiPct: s.pick.expectedRoi * 100,
    probPct: s.probabilityV2 * 100,
    quality: s.qualityGrade,
    primary,
    reasons:
      primary === "budget"
        ? [`cost $${(s.pick.currentPremium * 100).toFixed(0)} exceeds budget`]
        : s.rejectionReasons,
  }));

  return {
    side, opt, spxTarget, dte, expectedMove,
    scored, valid, affordable, cheapest,
    recommended, bestRoi, bestBalanced, bestAffordable,
    diagnostics: {
      scanned: scored.length,
      rejected: rejectedCount,
      positiveRoi,
      rejectedByRoi,
      rejectedByProbability,
      rejectedByQuality,
      rejectedByTarget,
      rejectedByBudget,
      rejectedByOther,
      rejectedSamples,
    },
  };
}

// ----------------------------------------------------------------------------
// Decision layer
// ----------------------------------------------------------------------------

function sideScore(args: {
  side: "C" | "P";
  res: SideResult | null;
  marketBias: Dir | null;
  pull: { direction: Dir; strength: number } | null;
  wallAgreementScore: number | null;
  hitRatePctAvg: number | null;
}): { total: number; parts: Record<string, number> } {
  const { side, res, marketBias, pull, wallAgreementScore, hitRatePctAvg } = args;
  const sideDir: Dir = side === "C" ? "Bullish" : "Bearish";
  const parts: Record<string, number> = {};
  if (!res || !res.recommended) {
    return { total: -Infinity, parts: { unavailable: -Infinity } };
  }
  const r = res.recommended;
  parts.ev = r.evScore; // ROI%×prob — usually 0..50
  parts.quality = (r.qualityScore - 60) / 4; // -15..+10
  parts.distance = -r.distanceMoves * 3; // closer is better
  if (marketBias) parts.bias = marketBias === sideDir ? 10 : marketBias === "Neutral" ? 0 : -10;
  if (pull) {
    if (pull.direction === sideDir) parts.pull = pull.strength * 1.8;
    else if (pull.direction === "Neutral") parts.pull = 0;
    else parts.pull = -pull.strength * 1.8;
  }
  if (wallAgreementScore != null) parts.walls = (wallAgreementScore - 50) / 10; // -5..+5
  if (hitRatePctAvg != null) parts.hitRate = (hitRatePctAvg - 50) / 10; // -5..+5
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { total, parts };
}

type Decision = {
  finalSide: "C" | "P" | "WAIT";
  callScore: number;
  putScore: number;
  diff: number;
  reason: string;
  conflict: boolean;
  callParts: Record<string, number>;
  putParts: Record<string, number>;
};

function chooseSide(args: {
  callRes: SideResult | null;
  putRes: SideResult | null;
  marketBias: Dir | null;
  pull: { direction: Dir; strength: number } | null;
  wallAgreementScore: number | null;
  hitRatePctAvg: number | null;
}): Decision {
  const c = sideScore({ side: "C", res: args.callRes, ...args });
  const p = sideScore({ side: "P", res: args.putRes, ...args });
  const callAvail = args.callRes?.recommended != null;
  const putAvail = args.putRes?.recommended != null;
  const conflict =
    args.marketBias != null &&
    args.pull != null &&
    args.marketBias !== "Neutral" &&
    args.pull.direction !== "Neutral" &&
    args.marketBias !== args.pull.direction;

  if (!callAvail && !putAvail) {
    return {
      finalSide: "WAIT",
      callScore: c.total,
      putScore: p.total,
      diff: 0,
      reason: "No valid contract on either side meets quality/ROI filters.",
      conflict,
      callParts: c.parts,
      putParts: p.parts,
    };
  }
  if (!callAvail) {
    return {
      finalSide: "P",
      callScore: c.total,
      putScore: p.total,
      diff: p.total - c.total,
      reason: "Only the put side produced a valid recommendation.",
      conflict,
      callParts: c.parts,
      putParts: p.parts,
    };
  }
  if (!putAvail) {
    return {
      finalSide: "C",
      callScore: c.total,
      putScore: p.total,
      diff: c.total - p.total,
      reason: "Only the call side produced a valid recommendation.",
      conflict,
      callParts: c.parts,
      putParts: p.parts,
    };
  }
  const diff = c.total - p.total;
  if (Math.abs(diff) < DECISION_THRESHOLD) {
    return {
      finalSide: "WAIT",
      callScore: c.total,
      putScore: p.total,
      diff,
      reason: `Call score ${c.total.toFixed(1)} vs Put score ${p.total.toFixed(1)} too close (Δ ${Math.abs(diff).toFixed(1)} < ${DECISION_THRESHOLD}).`,
      conflict,
      callParts: c.parts,
      putParts: p.parts,
    };
  }
  const finalSide: "C" | "P" = diff > 0 ? "C" : "P";
  let reason =
    finalSide === "C"
      ? `Call score ${c.total.toFixed(1)} beats Put ${p.total.toFixed(1)} by ${diff.toFixed(1)}.`
      : `Put score ${p.total.toFixed(1)} beats Call ${c.total.toFixed(1)} by ${(-diff).toFixed(1)}.`;
  if (conflict) {
    const pullSide = args.pull!.direction === "Bullish" ? "Call" : "Put";
    const biasSide = args.marketBias === "Bullish" ? "Call" : "Put";
    if ((finalSide === "C" && pullSide === "Call") || (finalSide === "P" && pullSide === "Put")) {
      reason += ` ${pullSide} favored because magnet/gamma pull strength ${args.pull!.strength.toFixed(1)}/10 exceeds ${biasSide.toLowerCase()} bias.`;
    } else {
      reason += ` ${biasSide} side wins despite ${pullSide.toLowerCase()} pull (${args.pull!.strength.toFixed(1)}/10).`;
    }
  }
  return {
    finalSide,
    callScore: c.total,
    putScore: p.total,
    diff,
    reason,
    conflict,
    callParts: c.parts,
    putParts: p.parts,
  };
}

// ----------------------------------------------------------------------------
// UI helpers
// ----------------------------------------------------------------------------

function tpLadder(entry: number, target: number): { tp1: number; tp2: number; tp3: number; gain: number } {
  const gain = Math.max(0, target - entry);
  return { tp1: entry + gain * 0.33, tp2: entry + gain * 0.66, tp3: entry + gain, gain };
}

function SideCard({
  res,
  budget,
  effectiveBudget,
  isChosen,
  label,
  tone,
}: {
  res: SideResult | null;
  budget: number;
  effectiveBudget: number;
  isChosen: boolean;
  label: "Best Call" | "Best Put";
  tone: "bull" | "bear";
}) {
  const accent =
    tone === "bull"
      ? `${isChosen ? "border-bull bg-bull/10" : "border-bull/30 bg-bull/5"}`
      : `${isChosen ? "border-bear bg-bear/10" : "border-bear/30 bg-bear/5"}`;
  const text = tone === "bull" ? "text-bull" : "text-bear";
  if (!res || !res.recommended) {
    const d = res?.diagnostics;
    return (
      <div className={`rounded-md border-2 p-3 ${accent} text-[11px]`}>
        <div className={`mb-1 flex items-center justify-between text-sm font-bold ${text}`}>
          <span>
            {label}
            {isChosen && <span className="ml-2 rounded bg-foreground px-1 text-[10px] text-background">CHOSEN</span>}
          </span>
          {res && (
            <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              target SPX {fmt(res.spxTarget, 0)} · ±{fmt(res.expectedMove, 1)} · {res.dte}d
            </span>
          )}
        </div>
        <div className="text-muted-foreground">
          No {tone === "bull" ? "call" : "put"} passed all filters (ROI &gt; 0, quality ≥ C, prob ≥ {(MIN_PROBABILITY * 100).toFixed(0)}%, within budget).
        </div>
        {d && (
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 rounded border border-border bg-background/40 p-1.5 font-mono text-[10px]">
            <div><span className="text-muted-foreground">Scanned:</span> {d.scanned}</div>
            <div><span className="text-muted-foreground">Rejected:</span> {d.rejected}</div>
            <div><span className="text-muted-foreground">+ROI:</span> {d.positiveRoi}</div>
            <div><span className="text-muted-foreground">By ROI:</span> {d.rejectedByRoi}</div>
            <div><span className="text-muted-foreground">By Prob:</span> {d.rejectedByProbability}</div>
            <div><span className="text-muted-foreground">By Quality:</span> {d.rejectedByQuality}</div>
            <div><span className="text-muted-foreground">By Target:</span> {d.rejectedByTarget}</div>
            <div><span className="text-muted-foreground">By Budget:</span> {d.rejectedByBudget}</div>
          </div>
        )}
        {res?.cheapest && (
          <div className="mt-1 font-mono text-[10px] text-muted-foreground">
            Cheapest {res.cheapest.pick.contract.strike.toFixed(0)}
            {res.side} @ ${fmt(res.cheapest.pick.currentPremium)} (cost ${(res.cheapest.pick.currentPremium * 100).toFixed(0)})
          </div>
        )}
        {d && d.rejectedSamples.length > 0 && (
          <div className="mt-2">
            <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              First {d.rejectedSamples.length} rejected
            </div>
            <div className="max-h-40 overflow-auto rounded border border-border bg-background/40 p-1 font-mono text-[10px]">
              {d.rejectedSamples.map((r, i) => (
                <div key={i} className="border-b border-border/40 py-0.5 last:border-0">
                  <span className={`font-bold ${text}`}>{r.label}</span>{" "}
                  <span className="text-muted-foreground">
                    @ ${r.premium.toFixed(2)} · est ${r.estTarget.toFixed(2)} · ROI {r.roiPct.toFixed(0)}% · P{r.probPct.toFixed(0)}% · Q{r.quality}
                  </span>
                  <div className="text-[9px] text-muted-foreground">
                    → {r.primary === "budget" ? "Cost exceeds budget" : r.reasons.join("; ")}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }
  const s = res.recommended;
  const entry = s.pick.currentPremium;
  const target = s.pick.estimatedPremiumAtTarget;
  const { tp1, tp2, tp3, gain } = tpLadder(entry, target);
  const perContractCost = entry * 100;
  const contracts =
    perContractCost > 0
      ? Math.floor((effectiveBudget === Infinity ? perContractCost : effectiveBudget) / perContractCost)
      : 0;
  const capitalRequired = contracts * perContractCost;
  const expectedGain = contracts * gain * 100;
  return (
    <div className={`rounded-md border-2 p-3 ${accent}`}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className={`text-sm font-bold ${text}`}>
          {label}
          {isChosen && <span className="ml-2 rounded bg-foreground px-1 text-[10px] text-background">CHOSEN</span>}
        </div>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
          {s.qualityGrade} · Q{s.qualityScore}
        </span>
      </div>
      <div className={`font-mono text-base font-bold ${text}`}>
        SPX {s.pick.contract.strike.toFixed(0)}{res.side} @ ${fmt(entry)}
      </div>
      <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px]">
        <div><span className="text-muted-foreground">Cost:</span> {dollars(perContractCost)}</div>
        <div><span className="text-muted-foreground">Est @ Target:</span> <span className={text}>${fmt(target)}</span></div>
        <div><span className="text-muted-foreground">ROI:</span> <span className={text}>{pct(s.pick.expectedRoi * 100)}</span></div>
        <div><span className="text-muted-foreground">Probability:</span> {(s.probabilityV2 * 100).toFixed(0)}%</div>
        <div><span className="text-muted-foreground">EV Score:</span> <span className="font-bold">{s.evScore.toFixed(0)}</span></div>
        <div><span className="text-muted-foreground">Dist:</span> {s.distanceMoves.toFixed(2)}× move</div>
        <div><span className="text-muted-foreground">Contracts:</span> <span className="font-bold">{contracts}</span></div>
        <div><span className="text-muted-foreground">Budget Used:</span> {dollars(capitalRequired)}{budget > 0 ? ` / ${dollars(budget)}` : ""}</div>
        <div className="col-span-2"><span className="text-muted-foreground">Expected Gain:</span> <span className={`${text} font-bold`}>{dollars(expectedGain)}</span></div>
      </div>
      {gain > 0 ? (
        <div className="mt-2 grid grid-cols-3 gap-1 font-mono text-[10px]">
          {[
            { label: "TP1", px: tp1 },
            { label: "TP2", px: tp2 },
            { label: "TP3", px: tp3 },
          ].map((lvl) => {
            const r = entry > 0 ? ((lvl.px - entry) / entry) * 100 : 0;
            return (
              <div key={lvl.label} className="rounded border border-border bg-background/60 p-1.5">
                <div className="text-[9px] uppercase text-muted-foreground">{lvl.label}</div>
                <div className="font-bold">${fmt(lvl.px)}</div>
                <div className="text-[9px] text-muted-foreground">{pct(r)}</div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-2 rounded border border-bear/40 bg-bear/5 p-1.5 text-[10px] text-bear">
          Target does not produce profit — TP ladder hidden.
        </div>
      )}
      <div className="mt-1 text-[10px] text-muted-foreground">
        Target SPY → SPX {fmt(res.spxTarget, 0)} · {res.dte}d · expMove ±{fmt(res.expectedMove, 1)}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// Main panel
// ----------------------------------------------------------------------------

export function ProfitMaximizerPanel(props: ProfitMaximizerInputs) {
  const [budgetInput, setBudgetInput] = useState<string>(String(loadBudget()));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [accountSize, setAccountSize] = useState<string>("");
  const [riskPct, setRiskPct] = useState<string>("");
  const [maxContractsInput, setMaxContractsInput] = useState<string>("");

  const budget = (() => {
    const n = parseFloat(budgetInput);
    return Number.isFinite(n) && n > 0 ? n : 0;
  })();
  useEffect(() => {
    if (typeof window !== "undefined" && budget > 0) {
      window.localStorage.setItem(BUDGET_KEY, String(budget));
    }
  }, [budget]);

  const acct = parseFloat(accountSize);
  const rp = parseFloat(riskPct);
  const advancedCap =
    Number.isFinite(acct) && acct > 0 && Number.isFinite(rp) && rp > 0
      ? acct * (rp / 100)
      : Infinity;
  const maxContractsCap = (() => {
    const n = parseInt(maxContractsInput, 10);
    return Number.isFinite(n) && n > 0 ? n : Infinity;
  })();
  const effectiveBudget = Math.min(budget || Infinity, advancedCap);

  const ready =
    props.spxPrice != null &&
    props.spyPrice != null &&
    props.ratio != null &&
    props.spxChain != null &&
    props.spxChain.strikes.length > 0;

  const histHit =
    props.targetHitRate != null && props.targetHitRate > 0 ? props.targetHitRate / 100 : null;

  // v3.7 — read shared marketStructure for Gravity-zone target preference.
  const [marketStructure, setMarketStructure] = useState<any>(null);
  useEffect(() => {
    const read = () => {
      if (typeof window === "undefined") return;
      setMarketStructure((window as any).__marketStructure ?? null);
    };
    read();
    const id = setInterval(read, 2000);
    return () => clearInterval(id);
  }, []);

  // Default per-side targets. v3.7: prefer Institutional Gravity Zone over
  // legacy magnet — upper-edge for calls, floor.high for puts. Falls back to
  // the prop-supplied target or a soft default so the optimizer can still rank.
  const callTarget = useMemo(() => {
    if (marketStructure?.gravityZone?.high != null && props.spyPrice != null && props.spyPrice < marketStructure.gravityZone.high) {
      return marketStructure.gravityZone.high;
    }
    if (props.spyTargetCall != null) return props.spyTargetCall;
    if (props.side === "C" && props.spyTarget != null) return props.spyTarget;
    if (props.spyPrice != null) return props.spyPrice * 1.0025;
    return null;
  }, [marketStructure, props.spyTargetCall, props.side, props.spyTarget, props.spyPrice]);

  const putTarget = useMemo(() => {
    if (marketStructure?.floor?.high != null && props.spyPrice != null && props.spyPrice > marketStructure.floor.high) {
      return marketStructure.floor.high;
    }
    if (props.spyTargetPut != null) return props.spyTargetPut;
    if (props.side === "P" && props.spyTarget != null) return props.spyTarget;
    if (props.spyPrice != null) return props.spyPrice * 0.9975;
    return null;
  }, [marketStructure, props.spyTargetPut, props.side, props.spyTarget, props.spyPrice]);

  const callRes = useMemo<SideResult | null>(() => {
    if (!ready || callTarget == null) return null;
    return runSide({
      side: "C",
      spxPrice: props.spxPrice!,
      spyPrice: props.spyPrice!,
      spyTarget: callTarget,
      ratio: props.ratio!,
      chain: props.spxChain!,
      confidence: props.confidence,
      historicalHit: histHit,
      effectiveBudget,
    });
  }, [ready, callTarget, props.spxPrice, props.spyPrice, props.ratio, props.spxChain, props.confidence, histHit, effectiveBudget]);

  const putRes = useMemo<SideResult | null>(() => {
    if (!ready || putTarget == null) return null;
    return runSide({
      side: "P",
      spxPrice: props.spxPrice!,
      spyPrice: props.spyPrice!,
      spyTarget: putTarget,
      ratio: props.ratio!,
      chain: props.spxChain!,
      confidence: props.confidence,
      historicalHit: histHit,
      effectiveBudget,
    });
  }, [ready, putTarget, props.spxPrice, props.spyPrice, props.ratio, props.spxChain, props.confidence, histHit, effectiveBudget]);

  const hitRatePctAvg =
    props.gammaHitRatePct != null && props.magnetHitRatePct != null
      ? (props.gammaHitRatePct + props.magnetHitRatePct) / 2
      : props.gammaHitRatePct ?? props.magnetHitRatePct ?? null;

  const pullForDecision = props.directionalPull
    ? { direction: props.directionalPull.direction, strength: props.directionalPull.strength }
    : null;

  const decision = useMemo(
    () =>
      chooseSide({
        callRes,
        putRes,
        marketBias: props.marketBias ?? null,
        pull: pullForDecision,
        wallAgreementScore: props.wallAgreementScore ?? null,
        hitRatePctAvg,
      }),
    [callRes, putRes, props.marketBias, pullForDecision, props.wallAgreementScore, hitRatePctAvg],
  );

  // ── Publish diagnostics + single-source recommendation ──────────────────────
  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window as unknown as {
      __profitMaximizerDiag?: unknown;
      __profitMaximizerDual?: unknown;
      __profitMaximizerRec?: unknown;
    };

    const sideSummary = (r: SideResult | null) => {
      if (!r) return { scanned: 0, valid: 0, affordable: 0, rejected: 0, best: null as any, diagnostics: null as any };
      const rec = r.recommended;
      return {
        scanned: r.scored.length,
        valid: r.valid.length,
        affordable: r.affordable.length,
        rejected: r.scored.filter((s) => s.rejected).length,
        diagnostics: r.diagnostics,
        spxTarget: r.spxTarget,
        expectedMove: r.expectedMove,
        dte: r.dte,
        cheapest: r.cheapest
          ? {
              contract: `SPX ${r.cheapest.pick.contract.strike.toFixed(0)}${r.side}`,
              premium: r.cheapest.pick.currentPremium,
              costPerContract: r.cheapest.pick.currentPremium * 100,
            }
          : null,
        best: rec
          ? {
              contract: `SPX ${rec.pick.contract.strike.toFixed(0)}${r.side}`,
              premium: rec.pick.currentPremium,
              estAtTarget: rec.pick.estimatedPremiumAtTarget,
              roiPct: rec.pick.expectedRoi * 100,
              probabilityPct: rec.probabilityV2 * 100,
              qualityGrade: rec.qualityGrade,
              qualityScore: rec.qualityScore,
              evScore: rec.evScore,
              spxTarget: r.spxTarget,
              expectedMove: r.expectedMove,
              dte: r.dte,
            }
          : null,
      };
    };

    const dual = {
      version: "3.5.0",
      directionAware: true,
      callsScanned: callRes?.scored.length ?? 0,
      putsScanned: putRes?.scored.length ?? 0,
      call: sideSummary(callRes),
      put: sideSummary(putRes),
      callScore: decision.callScore,
      putScore: decision.putScore,
      callScoreParts: decision.callParts,
      putScoreParts: decision.putParts,
      finalSide: decision.finalSide,
      reasonSelected: decision.reason,
      conflictDetected: decision.conflict,
      marketBias: props.marketBias ?? null,
      directionalPull: props.directionalPull ?? null,
      wallAgreementScore: props.wallAgreementScore ?? null,
      decisionThreshold: DECISION_THRESHOLD,
      budgetUsd: budget,
      effectiveBudget: effectiveBudget === Infinity ? null : effectiveBudget,
      probabilityModel: PROB_MODEL_VERSION,
    };
    w.__profitMaximizerDual = dual;

    // Back-compat single diag mirrors final side.
    const chosen =
      decision.finalSide === "C" ? callRes : decision.finalSide === "P" ? putRes : null;
    w.__profitMaximizerDiag = {
      version: "3.5.0",
      directionAware: true,
      biasSide:
        decision.finalSide === "C" ? "CALL" : decision.finalSide === "P" ? "PUT" : "WAIT",
      callsScanned: dual.callsScanned,
      putsScanned: dual.putsScanned,
      contractsEvaluated: (callRes?.scored.length ?? 0) + (putRes?.scored.length ?? 0),
      contractsRejected:
        (callRes?.scored.filter((s) => s.rejected).length ?? 0) +
        (putRes?.scored.filter((s) => s.rejected).length ?? 0),
      finalContract: chosen?.recommended
        ? `SPX ${chosen.recommended.pick.contract.strike.toFixed(0)}${chosen.side}`
        : null,
      reasonSelected: decision.reason,
      conflictDetected: decision.conflict,
      targetSource:
        decision.finalSide === "C"
          ? "Trade Command Center · Best Call target"
          : decision.finalSide === "P"
            ? "Trade Command Center · Best Put target"
            : "n/a (WAIT)",
      budgetUsd: budget,
      effectiveBudget: effectiveBudget === Infinity ? null : effectiveBudget,
    };

    if (chosen?.recommended) {
      const rec = chosen.recommended;
      const { tp1, tp2, tp3, gain } = tpLadder(rec.pick.currentPremium, rec.pick.estimatedPremiumAtTarget);
      const perContractCost = rec.pick.currentPremium * 100;
      const rawContracts =
        perContractCost > 0
          ? Math.floor((effectiveBudget === Infinity ? perContractCost : effectiveBudget) / perContractCost)
          : 0;
      const contracts = Math.max(0, Math.min(rawContracts, maxContractsCap));
      const capitalRequired = contracts * perContractCost;
      const expectedGain = contracts * gain * 100;
      const expectedRoiPct = capitalRequired > 0 ? (expectedGain / capitalRequired) * 100 : 0;
      w.__profitMaximizerRec = {
        version: "3.5.0",
        source: "Profit Maximizer (dual-side)",
        side: chosen.side,
        sideLabel: chosen.side === "C" ? "CALL" : "PUT",
        contractLabel: `SPX ${rec.pick.contract.strike.toFixed(0)}${chosen.side}`,
        strike: rec.pick.contract.strike,
        expiration: rec.pick.contract.expiration,
        spyTarget: chosen.side === "C" ? callTarget : putTarget,
        spxTarget: chosen.spxTarget,
        premium: rec.pick.currentPremium,
        estAtTarget: rec.pick.estimatedPremiumAtTarget,
        projectedRoiPct: rec.pick.expectedRoi * 100,
        probabilityPct: rec.probabilityV2 * 100,
        qualityGrade: rec.qualityGrade,
        qualityScore: rec.qualityScore,
        evScore: rec.evScore,
        budget,
        effectiveBudget: effectiveBudget === Infinity ? null : effectiveBudget,
        contracts,
        capitalRequired,
        expectedGain,
        expectedRoiPct,
        tp1, tp2, tp3,
        sellLimit: tp3,
        decisionReason: decision.reason,
        conflictDetected: decision.conflict,
      };
    } else {
      w.__profitMaximizerRec = null;
    }
  }, [callRes, putRes, decision, props.marketBias, props.directionalPull, props.wallAgreementScore, budget, effectiveBudget, maxContractsCap, callTarget, putTarget]);

  if (!ready) {
    return (
      <div className="mb-4 rounded-lg border border-dashed border-border bg-background/40 p-3 text-xs text-muted-foreground">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider">
          Profit Maximizer v3.5
        </div>
        Waiting for SPX chain and live prices to rank contracts on both sides.
      </div>
    );
  }

  const finalTone =
    decision.finalSide === "C"
      ? "bg-bull/15 border-bull/50 text-bull"
      : decision.finalSide === "P"
        ? "bg-bear/15 border-bear/50 text-bear"
        : "bg-magnet/15 border-magnet/50 text-magnet";

  const finalLabel =
    decision.finalSide === "C" ? "CALL" : decision.finalSide === "P" ? "PUT" : "WAIT";

  return (
    <div className="mb-4 rounded-lg border-2 border-primary/30 bg-background/40 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-bold">Profit Maximizer v3.5 — Dual-Side Engine</div>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
          Bias hint: {props.side === "C" ? "CALL" : props.side === "P" ? "PUT" : "—"}
        </span>
      </div>

      {/* DECISION BANNER */}
      <div className={`mb-3 rounded-md border-2 p-3 ${finalTone}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wider opacity-80">Decision</div>
            <div className="text-lg font-bold">{finalLabel}</div>
          </div>
          <div className="text-right font-mono text-[11px]">
            <div>Call score: <span className="font-bold">{decision.callScore.toFixed(1)}</span></div>
            <div>Put score: <span className="font-bold">{decision.putScore.toFixed(1)}</span></div>
            <div className="text-[10px] opacity-70">Δ {Math.abs(decision.diff).toFixed(1)} (threshold {DECISION_THRESHOLD})</div>
          </div>
        </div>
        {decision.conflict && (
          <div className="mt-1 rounded bg-background/50 px-2 py-1 text-[11px] font-semibold">
            ⚠ Bias/Pull Conflict Detected — Market Bias{" "}
            <span className="font-bold">{props.marketBias}</span> vs Directional Pull{" "}
            <span className="font-bold">
              {props.directionalPull?.direction}
              {props.directionalPull?.target != null ? ` toward ${props.directionalPull.target}` : ""}
            </span>
          </div>
        )}
        <div className="mt-1 text-[11px] opacity-90">{decision.reason}</div>
      </div>

      {/* DUAL CARDS */}
      <div className="mb-3 grid gap-3 lg:grid-cols-2">
        <SideCard
          res={callRes}
          budget={budget}
          effectiveBudget={effectiveBudget}
          isChosen={decision.finalSide === "C"}
          label="Best Call"
          tone="bull"
        />
        <SideCard
          res={putRes}
          budget={budget}
          effectiveBudget={effectiveBudget}
          isChosen={decision.finalSide === "P"}
          label="Best Put"
          tone="bear"
        />
      </div>

      {/* BUDGET INPUT */}
      <div className="mb-3 rounded-md border border-border bg-background/60 p-2">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[11px]">
            <span className="font-semibold">Trade Budget ($)</span>
            <input
              inputMode="decimal"
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value)}
              className="w-24 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[12px]"
            />
          </label>
          <div className="flex flex-wrap gap-1">
            {BUDGET_PRESETS.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setBudgetInput(String(b))}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  budget === b
                    ? "border-foreground bg-foreground/10"
                    : "border-border bg-background hover:bg-muted"
                }`}
              >
                ${b}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowAdvanced((s) => !s)}
            className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted"
          >
            {showAdvanced ? "Hide" : "Advanced"}
          </button>
        </div>
        {showAdvanced && (
          <div className="mt-2 flex flex-wrap items-end gap-2 text-[10px]">
            <label className="flex flex-col">
              <span className="text-muted-foreground">Account ($)</span>
              <input
                inputMode="decimal"
                value={accountSize}
                onChange={(e) => setAccountSize(e.target.value)}
                placeholder="25000"
                className="w-24 rounded border border-border bg-background px-1.5 py-0.5 font-mono"
              />
            </label>
            <label className="flex flex-col">
              <span className="text-muted-foreground">Max Risk %</span>
              <input
                inputMode="decimal"
                value={riskPct}
                onChange={(e) => setRiskPct(e.target.value)}
                placeholder="2"
                className="w-16 rounded border border-border bg-background px-1.5 py-0.5 font-mono"
              />
            </label>
            <label className="flex flex-col">
              <span className="text-muted-foreground">Max Contracts</span>
              <input
                inputMode="decimal"
                value={maxContractsInput}
                onChange={(e) => setMaxContractsInput(e.target.value)}
                placeholder="∞"
                className="w-16 rounded border border-border bg-background px-1.5 py-0.5 font-mono"
              />
            </label>
            {advancedCap !== Infinity && advancedCap < budget && (
              <div className="text-[10px] text-magnet">
                Advanced cap {dollars(advancedCap)} overrides budget.
              </div>
            )}
          </div>
        )}
      </div>

      {/* DIAGNOSTICS */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 rounded border border-border bg-background/30 p-2 font-mono text-[10px] sm:grid-cols-4">
        <div><span className="text-muted-foreground">Calls Scanned:</span> {callRes?.scored.length ?? 0}</div>
        <div><span className="text-muted-foreground">Puts Scanned:</span> {putRes?.scored.length ?? 0}</div>
        <div><span className="text-muted-foreground">Call Valid:</span> {callRes?.valid.length ?? 0}</div>
        <div><span className="text-muted-foreground">Put Valid:</span> {putRes?.valid.length ?? 0}</div>
        <div><span className="text-muted-foreground">Call Affordable:</span> {callRes?.affordable.length ?? 0}</div>
        <div><span className="text-muted-foreground">Put Affordable:</span> {putRes?.affordable.length ?? 0}</div>
        <div><span className="text-muted-foreground">Bias:</span> {props.marketBias ?? "—"}</div>
        <div>
          <span className="text-muted-foreground">Pull:</span>{" "}
          {props.directionalPull
            ? `${props.directionalPull.direction} ${props.directionalPull.strength.toFixed(1)}/10`
            : "—"}
        </div>
      </div>
    </div>
  );
}

export default ProfitMaximizerPanel;
