// Profit Maximizer Panel v2.9.0
// Renders the highest-ROI / balanced / safer SPX contract picks for the
// currently recommended trade direction, including TP1/TP2/TP3 sell-limit
// prices and an optional position-sizing calculator.

import { useMemo, useState } from "react";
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
  /** "C" or "P" — derived from TCC fiftyPct.pickSide or bias */
  side: "C" | "P" | null;
  spxPrice: number | null;
  /** SPY target from the recommended setup (call wall / put wall) */
  spyTarget: number | null;
  spyPrice: number | null;
  /** SPX/SPY ratio (≈10) */
  ratio: number | null;
  spxChain: SpxChainLike | null;
  regime: string | null;
  /** 0..100 — TCC confidence */
  confidence: number;
  /** Optional historical target hit rate (0..1) */
  targetHitRate?: number | null;
  avgOvershootPct?: number | null;
  /** Next SPY wall beyond the primary target (call/put) for TP3 cap */
  nextSpyWallBeyondTarget?: number | null;
};

function fmt(n: number, d = 2): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}
function pct(n: number, d = 1): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;
}
function dollars(n: number): string {
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function daysUntil(iso: string): number {
  if (!iso) return 1;
  const exp = new Date(iso + "T16:00:00-04:00").getTime();
  const now = Date.now();
  return Math.max(1, Math.ceil((exp - now) / 86400000));
}

function buildRawContracts(
  chain: SpxChainLike,
  side: "C" | "P",
  spxTarget: number,
  spxPrice: number,
): RawContract[] {
  // Filter to nearby strikes (±50 SPX points from spot OR target, whichever wider)
  const lo = Math.min(spxPrice, spxTarget) - 60;
  const hi = Math.max(spxPrice, spxTarget) + 60;
  const out: RawContract[] = [];
  for (const r of chain.strikes) {
    if (r.strike < lo || r.strike > hi) continue;
    const mid = side === "C" ? r.callMid : r.putMid;
    if (!mid || mid <= 0) continue;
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

export function ProfitMaximizerPanel(props: ProfitMaximizerInputs) {
  const [accountSize, setAccountSize] = useState<string>("");
  const [riskPct, setRiskPct] = useState<string>("2");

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
    const expectedMove = Math.abs(spxTarget - spxPrice);
    const contracts = buildRawContracts(chain, side, spxTarget, spxPrice);
    const opt = optimizeContracts({
      side,
      spot: spxPrice,
      targetPrice: spxTarget,
      expectedMove,
      probability: Math.max(0.1, Math.min(0.95, props.confidence / 100)),
      daysToExpiration: dte,
      contracts,
    });
    return { opt, spxTarget, dte };
  }, [
    ready,
    props.side,
    props.spxPrice,
    props.spyPrice,
    props.spyTarget,
    props.ratio,
    props.spxChain,
    props.confidence,
  ]);

  if (!ready || !result || !result.opt.bestRoi) {
    return (
      <div className="mb-4 rounded-lg border border-dashed border-border bg-background/40 p-3 text-xs text-muted-foreground">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider">
          Profit Maximizer
        </div>
        Waiting for SPX chain + recommended target to rank contracts by ROI.
      </div>
    );
  }

  const { opt, spxTarget, dte } = result;
  const side = props.side!;
  const sideTone = side === "C" ? "text-bull" : "text-bear";
  const sideAccent = side === "C" ? "border-bull/40 bg-bull/5" : "border-bear/40 bg-bear/5";
  const labelSide = side === "C" ? "Call" : "Put";

  // ---- Position sizing inputs (drive affordability + contract selection) ----
  const acct = parseFloat(accountSize);
  const rp = parseFloat(riskPct);
  const hasSizingInputs = Number.isFinite(acct) && acct > 0 && Number.isFinite(rp) && rp > 0;
  const maxCapital = hasSizingInputs ? acct * (rp / 100) : Infinity;

  // ---- Affordability-aware pick selection ----
  // Default to the unconstrained Best ROI. If user supplied account+risk,
  // search the ranked list for the highest-ROI contract that fits the budget.
  const unconstrainedBestRoi = opt.bestRoi!;
  const affordableCandidates = hasSizingInputs
    ? opt.ranked
        .filter((p) => p.currentPremium * 100 <= maxCapital)
        .sort((a, b) => b.expectedRoi - a.expectedRoi)
    : [];
  const noAffordable = hasSizingInputs && affordableCandidates.length === 0;
  const bestRoi: ContractPick = hasSizingInputs && affordableCandidates[0]
    ? affordableCandidates[0]
    : unconstrainedBestRoi;
  const affordabilityDowngrade =
    hasSizingInputs &&
    !noAffordable &&
    bestRoi.contract.strike !== unconstrainedBestRoi.contract.strike;

  const balanced = opt.bestRiskAdjusted;
  const safer = opt.bestProbability;

  // ---- TP ladder (explicit math; do NOT use take-profit engine here) ----
  // Per spec:
  //   TP1 = entry + 33% of projected gain
  //   TP2 = entry + 66% of projected gain
  //   TP3 = estimated premium at target
  //   Suggested sell-limit = TP3
  const entryPx = bestRoi.currentPremium;
  const targetPx = bestRoi.estimatedPremiumAtTarget;
  const projectedGain = Math.max(0, targetPx - entryPx);
  const tp1Px = entryPx + projectedGain * 0.33;
  const tp2Px = entryPx + projectedGain * 0.66;
  const tp3Px = entryPx + projectedGain; // == targetPx when gain >= 0
  const sellLimitPx = tp3Px;
  const ladder = [
    { label: "TP1", px: tp1Px, frac: 0.33 },
    { label: "TP2", px: tp2Px, frac: 0.66 },
    { label: "TP3", px: tp3Px, frac: 1.0 },
  ];

  // ---- Position sizing math (recomputed on every input change) ----
  let sizing: null | {
    contracts: number;
    capitalRequired: number;
    maxRiskDollars: number;
    expectedGainDollars: number;
    expectedRoiPct: number;
  } = null;
  if (hasSizingInputs && !noAffordable) {
    const perContractCost = entryPx * 100;
    const perContractGain = projectedGain * 100;
    const contracts = perContractCost > 0
      ? Math.max(0, Math.floor(maxCapital / perContractCost))
      : 0;
    const capitalRequired = contracts * perContractCost;
    sizing = {
      contracts,
      capitalRequired,
      maxRiskDollars: capitalRequired,
      expectedGainDollars: contracts * perContractGain,
      expectedRoiPct: capitalRequired > 0
        ? ((contracts * perContractGain) / capitalRequired) * 100
        : 0,
    };
  }

  const riskLabel = (p: ContractPick) =>
    p.expectedRoi > 1.5 ? "High" : p.expectedRoi > 0.6 ? "Moderate" : "Low";

  return (
    <div className={`mb-4 rounded-lg border-2 p-3 ${sideAccent}`}>
      <div className="mb-2 flex items-center justify-between">
        <div className={`text-sm font-bold ${sideTone}`}>
          Profit Maximizer — Best {labelSide}
        </div>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
          Target SPX ${fmt(spxTarget, 0)} · {dte}d · {opt.diagnostics.sampledCount} evaluated
        </span>
      </div>

      {noAffordable && (
        <div className="mb-3 rounded-md border border-bear/50 bg-bear/10 p-2 text-[11px] text-bear">
          No affordable SPX contract fits this risk limit
          (max capital {dollars(maxCapital)}). Increase account size, raise max
          risk %, or trade SPY/XSP instead.
        </div>
      )}
      {affordabilityDowngrade && (
        <div className="mb-3 rounded-md border border-magnet/40 bg-magnet/10 p-2 text-[11px]">
          Best unconstrained ROI was SPX {unconstrainedBestRoi.contract.strike.toFixed(0)}{side}
          {" "}(${fmt(unconstrainedBestRoi.currentPremium)} / contract) — too expensive for your
          risk budget. Showing best affordable contract instead.
        </div>
      )}

      {/* RECOMMENDED TRADE */}
      <div className="mb-3 rounded-md border border-border bg-background/60 p-3">
        <div className="mb-1 flex items-center justify-between">
          <div className={`font-mono text-base font-bold ${sideTone}`}>
            SPX {bestRoi.contract.strike.toFixed(0)}{side}
          </div>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${
            riskLabel(bestRoi) === "Low" ? "bg-bull/15 text-bull border-bull/40"
            : riskLabel(bestRoi) === "Moderate" ? "bg-magnet/15 text-magnet border-magnet/40"
            : "bg-bear/15 text-bear border-bear/40"
          }`}>
            {riskLabel(bestRoi)} Risk
          </span>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] sm:grid-cols-3">
          <div><span className="text-muted-foreground">Current Premium:</span> ${fmt(entryPx)}</div>
          <div><span className="text-muted-foreground">Est. @ Target:</span> <span className={sideTone}>${fmt(targetPx)}</span></div>
          <div><span className="text-muted-foreground">Projected Gain:</span> <span className={sideTone}>{pct(bestRoi.expectedRoi * 100, 0)}</span></div>
          <div><span className="text-muted-foreground">$ Gain / contract:</span> {dollars(projectedGain * 100)}</div>
          <div><span className="text-muted-foreground">Probability:</span> {(bestRoi.probabilityScore * 100).toFixed(0)}%</div>
          <div><span className="text-muted-foreground">Sell Limit (TP3):</span> <span className="font-bold">${fmt(sellLimitPx)}</span></div>
        </div>
        <div className="mt-2 text-[11px] text-muted-foreground">
          Why: highest projected ROI {hasSizingInputs ? "that fits your risk budget" : ""} if SPX reaches {fmt(spxTarget, 0)}.
          {" "}Manage with TP levels below.
        </div>
      </div>

      {/* COMPARISON */}
      <div className="mb-3 grid gap-2 sm:grid-cols-3">
        {[
          { label: "Max ROI", pick: bestRoi, tone: sideTone },
          { label: "Balanced", pick: balanced, tone: "text-foreground" },
          { label: "Safer", pick: safer, tone: "text-muted-foreground" },
        ].map(({ label, pick, tone }) =>
          pick ? (
            <div key={label} className="rounded border border-border bg-background/40 p-2 text-[11px]">
              <div className="text-[10px] font-semibold uppercase text-muted-foreground">{label}</div>
              <div className={`font-mono font-bold ${tone}`}>
                SPX {pick.contract.strike.toFixed(0)}{side} · {pct(pick.expectedRoi * 100, 0)}
              </div>
              <div className="font-mono text-muted-foreground">
                ${fmt(pick.currentPremium)} → ${fmt(pick.estimatedPremiumAtTarget)}
              </div>
            </div>
          ) : (
            <div key={label} className="rounded border border-dashed border-border p-2 text-[11px] text-muted-foreground">
              {label} — n/a
            </div>
          ),
        )}
      </div>

      {/* TAKE-PROFIT LIMITS */}
      <div className="mb-3 rounded-md border border-border bg-background/40 p-2">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Sell-Limit Ladder (option price)
        </div>
        <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
          {ladder.map((lvl) => {
            const roiPct = entryPx > 0 ? ((lvl.px - entryPx) / entryPx) * 100 : 0;
            return (
              <div key={lvl.label} className="rounded border border-border bg-background/60 p-2">
                <div className="text-[10px] uppercase text-muted-foreground">{lvl.label}</div>
                <div className="text-sm font-bold">${fmt(lvl.px)}</div>
                <div className="text-[10px] text-muted-foreground">
                  {projectedGain > 0 ? pct(roiPct, 0) : `${(lvl.frac * 100).toFixed(0)}%`}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          Entry ${fmt(entryPx)} → Target ${fmt(targetPx)} (gain ${fmt(projectedGain)}).
          {" "}Suggested sell limit <span className="font-mono font-bold">${fmt(sellLimitPx)}</span>; scale out at TP1/TP2 to lock risk.
        </div>
      </div>

      {/* POSITION SIZING */}
      <div className="rounded-md border border-border bg-background/40 p-2">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Position Sizing
        </div>
        <div className="flex flex-wrap items-end gap-2 text-[11px]">
          <label className="flex flex-col">
            <span className="text-muted-foreground">Account ($)</span>
            <input
              inputMode="decimal"
              value={accountSize}
              onChange={(e) => setAccountSize(e.target.value)}
              placeholder="e.g. 25000"
              className="w-28 rounded border border-border bg-background px-1.5 py-0.5 font-mono"
            />
          </label>
          <label className="flex flex-col">
            <span className="text-muted-foreground">Max Risk %</span>
            <input
              inputMode="decimal"
              value={riskPct}
              onChange={(e) => setRiskPct(e.target.value)}
              placeholder="2"
              className="w-20 rounded border border-border bg-background px-1.5 py-0.5 font-mono"
            />
          </label>
          {hasSizingInputs ? (
            noAffordable ? (
              <div className="flex-1 text-[11px] text-bear">
                Max capital {dollars(maxCapital)} — no SPX {labelSide} contract on the chain fits.
              </div>
            ) : sizing && sizing.contracts > 0 ? (
              <div className="flex flex-1 flex-wrap gap-x-4 gap-y-1 font-mono text-[11px]">
                <div><span className="text-muted-foreground">Max Capital:</span> {dollars(maxCapital)}</div>
                <div><span className="text-muted-foreground">Contracts:</span> <span className="font-bold">{sizing.contracts}</span></div>
                <div><span className="text-muted-foreground">Capital Req:</span> {dollars(sizing.capitalRequired)}</div>
                <div><span className="text-muted-foreground">Max Risk:</span> {dollars(sizing.maxRiskDollars)}</div>
                <div><span className="text-muted-foreground">Exp. Gain:</span> <span className={sideTone}>{dollars(sizing.expectedGainDollars)}</span></div>
                <div><span className="text-muted-foreground">Exp. ROI:</span> <span className={sideTone}>{pct(sizing.expectedRoiPct, 0)}</span></div>
              </div>
            ) : (
              <div className="text-[11px] text-bear">Budget too small for 1 contract.</div>
            )
          ) : (
            <div className="text-[11px] text-muted-foreground">
              Enter account size + risk % to size the trade.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default ProfitMaximizerPanel;
