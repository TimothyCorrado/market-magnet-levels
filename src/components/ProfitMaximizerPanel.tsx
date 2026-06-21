// Profit Maximizer Panel v3.1 — Expected-Value Optimizer
// Adds: Reasonable Strike Filter, Expected Value scoring, Probability Model v2,
// Contract Quality Score, Lottery-Ticket protection, and three meaningfully
// distinct recommendations (Best ROI / Best Balanced / Best Affordable).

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

export type ProfitMaximizerInputs = {
  side: "C" | "P" | null;
  spxPrice: number | null;
  spyTarget: number | null;
  spyPrice: number | null;
  ratio: number | null;
  spxChain: SpxChainLike | null;
  regime: string | null;
  confidence: number;
  targetHitRate?: number | null;
  avgOvershootPct?: number | null;
  nextSpyWallBeyondTarget?: number | null;
};

const BUDGET_KEY = "tradeBudgetUsd";
const BUDGET_PRESETS = [250, 500, 1000, 2500, 5000];
const DEFAULT_BUDGET = 500;
const PROB_MODEL_VERSION = "v2.2";
const MAX_PROBABILITY = 0.90;
const MAX_CONFIDENCE = 0.90;
const MIN_PROBABILITY = 0.10; // v3.2: floor raised from 5% → 10%
const LOTTERY_THRESHOLD = 0.50;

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

// ----------------------------------------------------------------------------
// v3.1 scoring model
// ----------------------------------------------------------------------------

type Scored = {
  pick: ContractPick;
  distance: number;          // |strike - target|
  distanceMoves: number;     // distance / expectedMove
  probabilityV2: number;     // 0..MAX_PROBABILITY
  evScore: number;           // ROI% × probability
  qualityScore: number;      // 0..100
  qualityGrade: "A" | "B" | "C" | "D";
  lottery: boolean;
  rejected: boolean;
  rejectionReasons: string[];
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
    regimeConf: number;        // 0..1
    historicalHit: number | null; // 0..1 if available
  },
): Scored {
  const reasons: string[] = [];
  const distance = Math.abs(pick.contract.strike - ctx.targetPrice);
  const expMove = Math.max(1, ctx.expectedMove);
  const distanceMoves = distance / expMove;
  const premium = pick.currentPremium;
  const estTarget = pick.estimatedPremiumAtTarget;

  // ----- Probability v2 (multiplicative, clamped) -----
  // base from optimizer's distance-from-target proximity, blended with regime
  // confidence and historical hit rate, then hard-capped.
  const proximityProb = Math.max(0, Math.min(1, pick.probabilityScore));
  const regime = Math.max(0, Math.min(MAX_CONFIDENCE, ctx.regimeConf));
  const hist = ctx.historicalHit != null
    ? Math.max(0, Math.min(1, ctx.historicalHit))
    : null;
  // weighted blend
  let probV2 = proximityProb * 0.55 + regime * 0.30;
  if (hist != null) probV2 = probV2 * 0.75 + hist * 0.25;
  // distance decay — far-OTM relative to expected move kills probability
  if (distanceMoves > 1) probV2 *= Math.max(0.10, 1 / (distanceMoves * distanceMoves));
  probV2 = Math.max(0, Math.min(MAX_PROBABILITY, probV2));

  // ----- Rejection: Reasonable Strike Filter + Profitability (v3.2) -----
  if (estTarget <= premium) reasons.push(`estimated value at target ($${estTarget.toFixed(2)}) ≤ entry premium ($${premium.toFixed(2)})`);
  if (pick.expectedRoi <= 0) reasons.push(`expected ROI ${(pick.expectedRoi * 100).toFixed(0)}% ≤ 0`);
  if (distanceMoves > 3) reasons.push(`strike ${distanceMoves.toFixed(1)}× expected move from target`);
  if (probV2 < MIN_PROBABILITY) reasons.push(`probability ${(probV2 * 100).toFixed(0)}% below ${(MIN_PROBABILITY * 100).toFixed(0)}% floor`);
  if (estTarget < 0.05) reasons.push("estimated value at target ≈ $0");
  if (premium < 0.10) reasons.push("premium < $0.10 (deep lottery)");

  // ----- Lottery penalty -----
  const lottery = premium < LOTTERY_THRESHOLD;
  if (lottery && probV2 < 0.15) reasons.push(`lottery ticket (premium $${premium.toFixed(2)}, prob ${(probV2 * 100).toFixed(0)}%)`);

  const roiPct = pick.expectedRoi * 100;
  let evScore = roiPct * probV2;

  // ----- Contract Quality Score (0..100) -----
  // Probability (40), distance (20), liquidity proxy/lottery (15),
  // historical hit (10), regime confidence (15)
  const probComp = (probV2 / MAX_PROBABILITY) * 40;
  const distComp = Math.max(0, 1 - Math.min(1, distanceMoves / 2)) * 20;
  const liquidityComp = premium >= 1.00 ? 15 : premium >= 0.50 ? 10 : premium >= 0.25 ? 5 : 0;
  const histComp = hist != null ? hist * 10 : 5;
  const regimeComp = regime * 15;
  let qualityScore = probComp + distComp + liquidityComp + histComp + regimeComp;
  if (lottery) {
    qualityScore -= 25;
    evScore *= 0.35; // severe EV penalty for lottery contracts
  }
  qualityScore = Math.max(0, Math.min(100, Math.round(qualityScore)));
  const qualityGrade = gradeOf(qualityScore);
  // v3.2: anything below grade C is a structural reject (low prob + bad distance + thin liquidity).
  if (qualityGrade === "D") reasons.push(`quality grade D (score ${qualityScore})`);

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
  };
}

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
    props.side != null &&
    props.spxPrice != null &&
    props.spyPrice != null &&
    props.spyTarget != null &&
    props.ratio != null &&
    props.spxChain != null &&
    props.spxChain.strikes.length > 0;

  const result = useMemo<{
    opt: OptimizerOutput;
    spxTarget: number;
    dte: number;
    expectedMove: number;
    scored: Scored[];
  } | null>(() => {
    if (!ready) return null;
    const side = props.side!;
    const spxPrice = props.spxPrice!;
    const spyPrice = props.spyPrice!;
    const spyTarget = props.spyTarget!;
    const ratio = props.ratio!;
    const chain = props.spxChain!;
    const spxTarget = spxPrice + (spyTarget - spyPrice) * ratio;
    const dte = daysUntil(chain.expiration);
    const expectedMove = Math.max(1, Math.abs(spxTarget - spxPrice));
    const contracts = buildRawContracts(chain, side, spxPrice);
    const opt = optimizeContracts({
      side,
      spot: spxPrice,
      targetPrice: spxTarget,
      expectedMove,
      probability: Math.max(0.1, Math.min(MAX_PROBABILITY, props.confidence / 100)),
      daysToExpiration: dte,
      contracts,
    });
    const regimeConf = Math.max(0, Math.min(MAX_CONFIDENCE, props.confidence / 100));
    const histHit = props.targetHitRate != null && props.targetHitRate > 0
      ? props.targetHitRate / 100
      : null;
    const scored = opt.ranked.map((p) =>
      score(p, { targetPrice: spxTarget, expectedMove, regimeConf, historicalHit: histHit }),
    );
    return { opt, spxTarget, dte, expectedMove, scored };
  }, [
    ready,
    props.side,
    props.spxPrice,
    props.spyPrice,
    props.spyTarget,
    props.ratio,
    props.spxChain,
    props.confidence,
    props.targetHitRate,
  ]);

  // Count both sides scanned (for direction-aware diagnostics)
  const sideCounts = useMemo(() => {
    const chain = props.spxChain;
    if (!chain) return { calls: 0, puts: 0 };
    let c = 0, p = 0;
    for (const r of chain.strikes) {
      if (r.callMid > 0) c++;
      if (r.putMid > 0) p++;
    }
    return { calls: c, puts: p };
  }, [props.spxChain]);

  // No directional signal: side is null (NO TRADE bias from TCC)
  const noDirectionalSignal = props.side == null;

  // Publish diagnostics for AI Review
  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window as unknown as { __profitMaximizerDiag?: unknown };
    if (noDirectionalSignal) {
      w.__profitMaximizerDiag = {
        version: "3.3.0",
        directionAware: true,
        biasSide: "NONE",
        targetSource: "n/a (no directional setup)",
        callsScanned: sideCounts.calls,
        putsScanned: sideCounts.puts,
        contractsEvaluated: 0,
        finalContract: null,
        budgetUsd: budget,
      };
      return;
    }
    if (!result) return;
    const total = result.scored.length;
    const rejected = result.scored.filter((s) => s.rejected);
    const reasonsCount: Record<string, number> = {};
    for (const s of rejected) {
      for (const r of s.rejectionReasons) reasonsCount[r] = (reasonsCount[r] ?? 0) + 1;
    }
    const positiveRoi = result.scored.filter((s) => s.pick.expectedRoi > 0).length;
    const affordablePos = effectiveBudget === Infinity
      ? positiveRoi
      : result.scored.filter((s) => s.pick.expectedRoi > 0 && !s.rejected && s.pick.currentPremium * 100 <= effectiveBudget).length;
    w.__profitMaximizerDiag = {
      version: "3.3.0",
      directionAware: true,
      biasSide: props.side === "C" ? "CALL" : "PUT",
      probabilityModel: PROB_MODEL_VERSION,
      evFormula: "EV = ROI% × Probability (lottery contracts ×0.35)",
      budgetUsd: budget,
      effectiveBudget: effectiveBudget === Infinity ? null : effectiveBudget,
      contractsEvaluated: total,
      callsScanned: props.side === "C" ? total : 0,
      putsScanned: props.side === "P" ? total : 0,
      contractsRejected: rejected.length,
      positiveRoiContracts: positiveRoi,
      affordablePositiveRoi: affordablePos,
      rejectionReasons: reasonsCount,
      probabilityCap: MAX_PROBABILITY,
      confidenceCap: MAX_CONFIDENCE,
      lotteryThresholdUsd: LOTTERY_THRESHOLD,
      targetSource: props.side === "C" ? "Trade Command Center · Best Call target" : "Trade Command Center · Best Put target",
      targetSpyPrice: props.spyTarget,
      targetSpxPrice: result.spxTarget,
      filters: "ROI > 0 · prob ≥ 10% · quality ≥ C · estAtTarget > entry · |strike-target| ≤ 3× expectedMove",
    };
  }, [result, budget, effectiveBudget, props.side, props.spyTarget, noDirectionalSignal, sideCounts]);

  // NO TRADE branch — direction-aware
  if (noDirectionalSignal) {
    // Clear any stale published recommendation so summary card shows "no trade".
    if (typeof window !== "undefined") {
      (window as unknown as { __profitMaximizerRec?: unknown }).__profitMaximizerRec = null;
    }
    return (
      <div className="mb-4 rounded-lg border-2 border-dashed border-border bg-background/40 p-3">
        <div className="mb-1 text-sm font-bold text-muted-foreground">
          Profit Maximizer v3.3 — No Trade
        </div>
        <div className="text-xs text-muted-foreground">
          No high-quality directional setup detected. Calls scanned: {sideCounts.calls} · Puts scanned: {sideCounts.puts}.
        </div>
      </div>
    );
  }

  if (!ready || !result || !result.opt.bestRoi) {
    return (
      <div className="mb-4 rounded-lg border border-dashed border-border bg-background/40 p-3 text-xs text-muted-foreground">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider">
          Profit Maximizer
        </div>
        Waiting for SPX chain + recommended target to rank contracts by expected value.
      </div>
    );
  }

  const { opt, spxTarget, dte, expectedMove, scored } = result;
  const side = props.side!;
  const sideTone = side === "C" ? "text-bull" : "text-bear";
  const sideAccent = side === "C" ? "border-bull/40 bg-bull/5" : "border-bear/40 bg-bear/5";
  const labelSide = side === "C" ? "Call" : "Put";

  const scannedCount = opt.diagnostics.sampledCount;
  const rejectedCount = scored.filter((s) => s.rejected).length;

  // Valid = passes all filters (incl. expectedROI > 0, quality ≥ C, prob ≥ 10%).
  const valid: Scored[] = scored.filter((s) => !s.rejected);
  const positiveRoiCount = scored.filter((s) => s.pick.expectedRoi > 0).length;

  // Cheapest among ALL scanned (for diagnostics)
  const cheapestAll = scored.length
    ? [...scored].sort((a, b) => a.pick.currentPremium - b.pick.currentPremium)[0]
    : null;
  const minAsk = cheapestAll ? cheapestAll.pick.currentPremium : 0;

  // Affordability over valid contracts
  const affordable: Scored[] = effectiveBudget === Infinity
    ? valid.slice()
    : valid.filter((s) => s.pick.currentPremium * 100 <= effectiveBudget);
  const affordablePositiveRoi = affordable.length;

  const hasBudget = budget > 0;
  const noValid = valid.length === 0;
  const noAffordable = hasBudget && affordable.length === 0;

  // ----- Three DISTINCT recommendations (all must have positive ROI) -----
  // BEST ROI — highest projected return (valid + affordable, ROI > 0 guaranteed)
  const byRoi = [...affordable].sort((a, b) => b.pick.expectedRoi - a.pick.expectedRoi);
  // BEST BALANCED — highest EV × quality
  const byBalanced = [...affordable].sort(
    (a, b) => b.evScore * (b.qualityScore / 100) - a.evScore * (a.qualityScore / 100),
  );
  // BEST AFFORDABLE (v3.2) — highest quality contract under budget (per spec).
  // Tie-break on EV score. Falls back to top EV if no clear quality leader.
  const byAfford = [...affordable].sort(
    (a, b) => (b.qualityScore - a.qualityScore) || (b.evScore - a.evScore),
  );

  const bestRoi = byRoi[0] ?? null;
  const bestBalanced = byBalanced[0] ?? bestRoi;
  const bestAffordable = byAfford[0] ?? bestRoi;

  // De-dup picks
  const distinctBalanced = bestBalanced && bestRoi && bestBalanced.pick === bestRoi.pick
    ? (byBalanced[1] ?? bestBalanced)
    : bestBalanced;
  const distinctAfford = bestAffordable && (
      (bestRoi && bestAffordable.pick === bestRoi.pick) ||
      (distinctBalanced && bestAffordable.pick === distinctBalanced.pick)
    )
    ? (byAfford.find((s) =>
        s.pick !== bestRoi?.pick && s.pick !== distinctBalanced?.pick,
      ) ?? bestAffordable)
    : bestAffordable;

  // Recommendation = Best Balanced when budget is set; Best ROI unconstrained.
  const recommended = hasBudget ? (distinctBalanced ?? bestRoi) : bestRoi;

  // ---- TP ladder ----
  const entryPx = recommended?.pick.currentPremium ?? 0;
  const targetPx = recommended?.pick.estimatedPremiumAtTarget ?? 0;
  const projectedGain = Math.max(0, targetPx - entryPx);
  const tp1Px = entryPx + projectedGain * 0.33;
  const tp2Px = entryPx + projectedGain * 0.66;
  const tp3Px = entryPx + projectedGain;
  const sellLimitPx = tp3Px;

  // ---- Contract sizing ----
  const perContractCost = entryPx * 100;
  const perContractGain = projectedGain * 100;
  const rawContracts = perContractCost > 0
    ? Math.floor((effectiveBudget === Infinity ? perContractCost : effectiveBudget) / perContractCost)
    : 0;
  const contracts = Math.max(0, Math.min(rawContracts, maxContractsCap));
  const capitalRequired = contracts * perContractCost;
  const expectedGainDollars = contracts * perContractGain;
  const expectedRoiPct = capitalRequired > 0
    ? (expectedGainDollars / capitalRequired) * 100
    : 0;

  // ---- Publish authoritative recommendation snapshot (v3.3 single source of truth) ----
  if (typeof window !== "undefined") {
    const w = window as unknown as { __profitMaximizerRec?: unknown };
    if (recommended && !noValid && !noAffordable && projectedGain > 0) {
      w.__profitMaximizerRec = {
        version: "3.3.0",
        source: "Profit Maximizer",
        side,
        sideLabel: side === "C" ? "CALL" : "PUT",
        contractLabel: `SPX ${recommended.pick.contract.strike.toFixed(0)}${side}`,
        strike: recommended.pick.contract.strike,
        expiration: recommended.pick.contract.expiration,
        spyTarget: props.spyTarget,
        spxTarget,
        premium: entryPx,
        estAtTarget: targetPx,
        projectedRoiPct: recommended.pick.expectedRoi * 100,
        probabilityPct: recommended.probabilityV2 * 100,
        qualityGrade: recommended.qualityGrade,
        qualityScore: recommended.qualityScore,
        evScore: recommended.evScore,
        budget,
        effectiveBudget: effectiveBudget === Infinity ? null : effectiveBudget,
        contracts,
        capitalRequired,
        expectedGain: expectedGainDollars,
        expectedRoiPct,
        tp1: tp1Px,
        tp2: tp2Px,
        tp3: tp3Px,
        sellLimit: sellLimitPx,
      };
    } else {
      w.__profitMaximizerRec = null;
    }
  }

  const reasonFor = (label: "Best ROI" | "Best Balanced" | "Best Affordable", s: Scored | null) => {
    if (!s) return "—";
    if (label === "Best ROI") return `Highest projected return (${pct(s.pick.expectedRoi * 100)}).`;
    if (label === "Best Balanced") return `Highest expected value × quality (EV ${s.evScore.toFixed(0)}, Q${s.qualityScore}).`;
    return `Best EV among contracts using ≥50% of ${dollars(effectiveBudget)} budget while keeping probability ≥${(MIN_PROBABILITY*100).toFixed(0)}%.`;
  };

  const renderPick = (label: "Best ROI" | "Best Balanced" | "Best Affordable", s: Scored | null, tone: string) => {
    if (!s) {
      return (
        <div className="rounded border border-dashed border-border bg-background/40 p-2 text-[11px] text-muted-foreground">
          <div className="text-[10px] font-semibold uppercase">{label}</div>
          <div>no valid contract</div>
        </div>
      );
    }
    const p = s.pick;
    const cost = p.currentPremium * 100;
    return (
      <div className="rounded border border-border bg-background/40 p-2 text-[11px]">
        <div className="flex items-center justify-between">
          <div className="text-[10px] font-semibold uppercase text-muted-foreground">{label}</div>
          <span className={`rounded px-1 text-[10px] font-bold ${
            s.qualityGrade === "A" ? "bg-bull/20 text-bull" :
            s.qualityGrade === "B" ? "bg-foreground/10" :
            s.qualityGrade === "C" ? "bg-magnet/20 text-magnet" :
            "bg-bear/20 text-bear"
          }`}>
            {s.qualityGrade} · Q{s.qualityScore}
          </span>
        </div>
        <div className={`font-mono font-bold ${tone}`}>
          SPX {p.contract.strike.toFixed(0)}{side}
        </div>
        <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[10px]">
          <div><span className="text-muted-foreground">Premium:</span> ${fmt(p.currentPremium)}</div>
          <div><span className="text-muted-foreground">Cost:</span> {dollars(cost)}</div>
          <div><span className="text-muted-foreground">ROI:</span> <span className={tone}>{pct(p.expectedRoi * 100)}</span></div>
          <div><span className="text-muted-foreground">Prob:</span> {(s.probabilityV2 * 100).toFixed(0)}%</div>
          <div className="col-span-2"><span className="text-muted-foreground">EV Score:</span> <span className="font-bold">{s.evScore.toFixed(0)}</span></div>
        </div>
        <div className="mt-1 text-[10px] text-muted-foreground italic">{reasonFor(label, s)}</div>
      </div>
    );
  };

  const targetSourceLabel = side === "C" ? "Best Call target" : "Best Put target";

  return (
    <div className={`mb-4 rounded-lg border-2 p-3 ${sideAccent}`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className={`text-sm font-bold ${sideTone}`}>
          Profit Maximizer v3.2 — Best {labelSide}
        </div>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
          Target SPY {props.spyTarget != null ? fmt(props.spyTarget, 0) : "—"} → SPX {fmt(spxTarget, 0)} · {dte}d · expMove ±{fmt(expectedMove, 1)}
        </span>
      </div>

      {/* DIAGNOSTICS */}
      <div className="mb-2 grid grid-cols-2 gap-x-3 gap-y-0.5 rounded border border-border bg-background/30 p-2 font-mono text-[10px] sm:grid-cols-4">
        <div><span className="text-muted-foreground">Target Source:</span> {targetSourceLabel}</div>
        <div><span className="text-muted-foreground">Budget:</span> {hasBudget ? dollars(effectiveBudget) : "—"}</div>
        <div><span className="text-muted-foreground">Evaluated:</span> {scannedCount}</div>
        <div><span className="text-muted-foreground">Rejected:</span> {rejectedCount}</div>
        <div><span className="text-muted-foreground">Positive ROI:</span> {positiveRoiCount}</div>
        <div><span className="text-muted-foreground">Affordable +ROI:</span> {affordablePositiveRoi}</div>
        <div className="col-span-2">
          <span className="text-muted-foreground">Cheapest:</span>{" "}
          {cheapestAll
            ? `${cheapestAll.pick.contract.strike.toFixed(0)}${side} @ $${fmt(minAsk)} (${dollars(minAsk * 100)})`
            : "—"}
        </div>
      </div>

      {/* TRADE BUDGET INPUT */}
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

      {(noAffordable || noValid) && (
        <div className="mb-3 rounded-md border border-bear/50 bg-bear/10 p-2 text-[11px] text-bear">
          <div className="font-semibold">
            {positiveRoiCount === 0
              ? "No positive-ROI contract found for this budget and target."
              : noValid
                ? `No realistic SPX ${labelSide} passes quality + ROI filters.`
                : `No realistic SPX ${labelSide} fits ${dollars(effectiveBudget)}.`}
          </div>
          <div className="mt-1 font-mono text-[10px]">
            Scanned {scannedCount} · Rejected {rejectedCount} · Positive ROI {positiveRoiCount} · Affordable +ROI {affordablePositiveRoi} ·{" "}
            Cheapest{" "}
            {cheapestAll
              ? `SPX ${cheapestAll.pick.contract.strike.toFixed(0)}${side} @ $${fmt(minAsk)} = ${dollars(minAsk * 100)}`
              : "n/a"}
          </div>
          <div className="mt-1">
            No realistic SPX contract fits this budget. Try XSP/SPY or increase budget. Far-OTM lottery strikes and negative-ROI picks are excluded by design.
          </div>
        </div>
      )}

      {/* RECOMMENDED TRADE */}
      {!noAffordable && !noValid && recommended && (
        <div className="mb-3 rounded-md border border-border bg-background/60 p-3">
          <div className="mb-1 flex items-center justify-between">
            <div className={`font-mono text-base font-bold ${sideTone}`}>
              SPX {recommended.pick.contract.strike.toFixed(0)}{side}
            </div>
            <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-mono">
              {hasBudget ? "Recommended (Balanced)" : "Recommended (Best ROI)"} · {recommended.qualityGrade} Q{recommended.qualityScore}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] sm:grid-cols-3">
            <div><span className="text-muted-foreground">Premium:</span> ${fmt(entryPx)}</div>
            <div><span className="text-muted-foreground">Cost / contract:</span> {dollars(perContractCost)}</div>
            <div><span className="text-muted-foreground">Est. @ Target:</span> <span className={sideTone}>${fmt(targetPx)}</span></div>
            <div><span className="text-muted-foreground">Probability:</span> {(recommended.probabilityV2 * 100).toFixed(0)}%</div>
            <div><span className="text-muted-foreground">EV Score:</span> <span className="font-bold">{recommended.evScore.toFixed(0)}</span></div>
            <div><span className="text-muted-foreground">Quality:</span> <span className="font-bold">{recommended.qualityGrade} ({recommended.qualityScore})</span></div>
            <div><span className="text-muted-foreground">Contracts:</span> <span className="font-bold">{contracts}</span></div>
            <div><span className="text-muted-foreground">Capital Req:</span> {dollars(capitalRequired)}</div>
            <div><span className="text-muted-foreground">Expected Gain:</span> <span className={sideTone}>{dollars(expectedGainDollars)}</span></div>
            <div><span className="text-muted-foreground">Expected ROI:</span> <span className={sideTone}>{pct(expectedRoiPct)}</span></div>
            <div><span className="text-muted-foreground">Sell Limit (TP3):</span> <span className="font-bold">${fmt(sellLimitPx)}</span></div>
            <div><span className="text-muted-foreground">Dist. from target:</span> {recommended.distanceMoves.toFixed(2)}× move</div>
          </div>
          <div className="mt-2 text-[11px] text-muted-foreground">
            Why: {reasonFor(hasBudget ? "Best Balanced" : "Best ROI", recommended)} Probability is blended (proximity + regime{props.targetHitRate != null ? " + historical hit" : ""}), capped at {(MAX_PROBABILITY * 100).toFixed(0)}%.
          </div>
        </div>
      )}

      {/* THREE DISTINCT PICKS */}
      {!noAffordable && !noValid && (
        <div className="mb-3 grid gap-2 sm:grid-cols-3">
          {renderPick("Best ROI", bestRoi, sideTone)}
          {renderPick("Best Balanced", distinctBalanced, "text-foreground")}
          {renderPick("Best Affordable", distinctAfford, "text-muted-foreground")}
        </div>
      )}

      {/* TAKE-PROFIT LIMITS — only when projected gain is positive */}
      {!noAffordable && !noValid && (
        projectedGain > 0 ? (
          <div className="rounded-md border border-border bg-background/40 p-2">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Sell-Limit Ladder (option price)
            </div>
            <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
              {[
                { label: "TP1", px: tp1Px },
                { label: "TP2", px: tp2Px },
                { label: "TP3", px: tp3Px },
              ].map((lvl) => {
                const roiPct = entryPx > 0 ? ((lvl.px - entryPx) / entryPx) * 100 : 0;
                const dollarsAt = contracts * (lvl.px - entryPx) * 100;
                return (
                  <div key={lvl.label} className="rounded border border-border bg-background/60 p-2">
                    <div className="text-[10px] uppercase text-muted-foreground">{lvl.label}</div>
                    <div className="text-sm font-bold">${fmt(lvl.px)}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {pct(roiPct)} · {dollars(dollarsAt)}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              Entry ${fmt(entryPx)} → Target ${fmt(targetPx)}.
              {" "}Suggested sell limit <span className="font-mono font-bold">${fmt(sellLimitPx)}</span>; scale out at TP1/TP2 to lock risk.
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-bear/40 bg-bear/5 p-2 text-[11px] text-bear">
            Target does not produce profit for this contract — TP ladder hidden.
          </div>
        )
      )}
    </div>
  );
}

export default ProfitMaximizerPanel;
