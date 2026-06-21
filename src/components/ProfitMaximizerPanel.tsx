// Profit Maximizer Panel v3.0 — Trade Budget Optimizer
// Driven by a single Trade Budget input ("How much do I want to spend?")
// and ranks affordable SPX contracts for the recommended trade direction.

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
  // Scan the FULL loaded SPX chain so cheap OTM strikes are not excluded.
  // For PUTs: include strikes at or below spot (plus a small ITM buffer).
  // For CALLs: include strikes at or above spot (plus a small ITM buffer).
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


// Persist budget so AI Review / TCC can mirror the value.
function loadBudget(): number {
  if (typeof window === "undefined") return DEFAULT_BUDGET;
  const raw = window.localStorage.getItem(BUDGET_KEY);
  const n = raw ? parseFloat(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BUDGET;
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

  // Advanced: if Account + Risk% provided, derive an alternative cap and use the smaller.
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
    const contracts = buildRawContracts(chain, side, spxPrice);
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

  // ---- Affordability filter over the FULL ranked candidate list ----
  const allRanked: ContractPick[] = opt.ranked;
  const scannedCount = opt.diagnostics.sampledCount;
  const cheapestPick = allRanked.length
    ? [...allRanked].sort((a, b) => a.currentPremium - b.currentPremium)[0]
    : null;
  const minAsk = cheapestPick ? cheapestPick.currentPremium : 0;

  const affordable: ContractPick[] = effectiveBudget === Infinity
    ? allRanked.slice()
    : allRanked.filter((p) => p.currentPremium * 100 <= effectiveBudget);

  const hasBudget = budget > 0;
  const noAffordable = hasBudget && affordable.length === 0;

  // Rank affordable contracts: ROI, balanced, probability.
  const byRoi = [...affordable].sort((a, b) => b.expectedRoi - a.expectedRoi);
  const byBalanced = [...affordable].sort(
    (a, b) => b.expectedRoi * b.probabilityScore - a.expectedRoi * a.probabilityScore,
  );
  const byProb = [...affordable].sort((a, b) => b.probabilityScore - a.probabilityScore);

  // Best Affordable = highest projected ROI within budget.
  const bestRoiPick = byRoi[0] ?? opt.bestRoi!;
  const bestBalancedPick = byBalanced[0] ?? opt.bestRiskAdjusted ?? bestRoiPick;
  const bestAffordablePick = byRoi[0] ?? bestRoiPick;
  const bestProbabilityPick = byProb[0] ?? bestRoiPick;
  void bestProbabilityPick;

  // Recommendation = Best Affordable when budget is set; otherwise unconstrained best ROI.
  const recommended = hasBudget ? bestAffordablePick : bestRoiPick;

  // ---- TP ladder (explicit math, scales to target) ----
  const entryPx = recommended.currentPremium;
  const targetPx = recommended.estimatedPremiumAtTarget;
  const projectedGain = Math.max(0, targetPx - entryPx);
  const tp1Px = entryPx + projectedGain * 0.33;
  const tp2Px = entryPx + projectedGain * 0.66;
  const tp3Px = entryPx + projectedGain;
  const sellLimitPx = tp3Px;

  // ---- Contract count optimization ----
  const perContractCost = entryPx * 100;
  const perContractGain = projectedGain * 100;
  const rawContracts = perContractCost > 0
    ? Math.floor(effectiveBudget / perContractCost)
    : 0;
  const contracts = Math.max(0, Math.min(rawContracts, maxContractsCap));
  const capitalRequired = contracts * perContractCost;
  const expectedGainDollars = contracts * perContractGain;
  const expectedRoiPct = capitalRequired > 0
    ? (expectedGainDollars / capitalRequired) * 100
    : 0;

  const renderPick = (label: string, pick: ContractPick, tone: string) => {
    const cost = pick.currentPremium * 100;
    const gain = Math.max(0, pick.estimatedPremiumAtTarget - pick.currentPremium) * 100;
    return (
      <div className="rounded border border-border bg-background/40 p-2 text-[11px]">
        <div className="text-[10px] font-semibold uppercase text-muted-foreground">{label}</div>
        <div className={`font-mono font-bold ${tone}`}>
          SPX {pick.contract.strike.toFixed(0)}{side}
        </div>
        <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[10px]">
          <div><span className="text-muted-foreground">Premium:</span> ${fmt(pick.currentPremium)}</div>
          <div><span className="text-muted-foreground">Cost:</span> {dollars(cost)}</div>
          <div><span className="text-muted-foreground">Gain:</span> <span className={tone}>{dollars(gain)}</span></div>
          <div><span className="text-muted-foreground">ROI:</span> <span className={tone}>{pct(pick.expectedRoi * 100)}</span></div>
          <div className="col-span-2"><span className="text-muted-foreground">Prob:</span> {(pick.probabilityScore * 100).toFixed(0)}%</div>
        </div>
      </div>
    );
  };

  return (
    <div className={`mb-4 rounded-lg border-2 p-3 ${sideAccent}`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className={`text-sm font-bold ${sideTone}`}>
          Profit Maximizer — Best {labelSide}
        </div>
        <span className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
          Target SPX ${fmt(spxTarget, 0)} · {dte}d · scanned {scannedCount} · affordable {affordable.length}
        </span>
      </div>

      {/* DIAGNOSTICS */}
      <div className="mb-2 grid grid-cols-2 gap-x-3 gap-y-0.5 rounded border border-border bg-background/30 p-2 font-mono text-[10px] sm:grid-cols-4">
        <div><span className="text-muted-foreground">Budget:</span> {hasBudget ? dollars(effectiveBudget) : "—"}</div>
        <div><span className="text-muted-foreground">Scanned:</span> {scannedCount}</div>
        <div><span className="text-muted-foreground">Affordable:</span> {affordable.length}</div>
        <div>
          <span className="text-muted-foreground">Cheapest:</span>{" "}
          {cheapestPick
            ? `${cheapestPick.contract.strike.toFixed(0)}${side} @ $${fmt(minAsk)} (${dollars(minAsk * 100)})`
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

      {noAffordable && (
        <div className="mb-3 rounded-md border border-bear/50 bg-bear/10 p-2 text-[11px] text-bear">
          <div className="font-semibold">
            No SPX {labelSide} fits {dollars(effectiveBudget)} after scanning the full chain.
          </div>
          <div className="mt-1 font-mono text-[10px]">
            Scanned {scannedCount} · Affordable 0 ·{" "}
            Cheapest{" "}
            {cheapestPick
              ? `SPX ${cheapestPick.contract.strike.toFixed(0)}${side} @ $${fmt(minAsk)} = ${dollars(minAsk * 100)}`
              : "n/a"}
          </div>
          <div className="mt-1">Try a larger budget, SPY, or XSP.</div>
        </div>
      )}

      {/* RECOMMENDATION REASON */}
      {!noAffordable && hasBudget && (
        <div className="mb-2 rounded border border-border bg-background/40 p-2 font-mono text-[10px] text-muted-foreground">
          <span className="text-foreground font-semibold">Selected:</span>{" "}
          SPX {recommended.contract.strike.toFixed(0)}{side} @ ${fmt(entryPx)} ({dollars(perContractCost)}).{" "}
          <span className="text-foreground">Reason:</span> highest projected ROI among {affordable.length} contracts ≤ {dollars(effectiveBudget)}.
        </div>
      )}


      {/* RECOMMENDED TRADE */}
      {!noAffordable && (
        <div className="mb-3 rounded-md border border-border bg-background/60 p-3">
          <div className="mb-1 flex items-center justify-between">
            <div className={`font-mono text-base font-bold ${sideTone}`}>
              SPX {recommended.contract.strike.toFixed(0)}{side}
            </div>
            <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-mono">
              {hasBudget ? "Best Affordable" : "Best ROI"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] sm:grid-cols-3">
            <div><span className="text-muted-foreground">Premium:</span> ${fmt(entryPx)}</div>
            <div><span className="text-muted-foreground">Cost / contract:</span> {dollars(perContractCost)}</div>
            <div><span className="text-muted-foreground">Est. @ Target:</span> <span className={sideTone}>${fmt(targetPx)}</span></div>
            <div><span className="text-muted-foreground">Contracts:</span> <span className="font-bold">{contracts}</span></div>
            <div><span className="text-muted-foreground">Capital Req:</span> {dollars(capitalRequired)}</div>
            <div><span className="text-muted-foreground">Probability:</span> {(recommended.probabilityScore * 100).toFixed(0)}%</div>
            <div><span className="text-muted-foreground">Expected Gain:</span> <span className={sideTone}>{dollars(expectedGainDollars)}</span></div>
            <div><span className="text-muted-foreground">Expected ROI:</span> <span className={sideTone}>{pct(expectedRoiPct)}</span></div>
            <div><span className="text-muted-foreground">Sell Limit (TP3):</span> <span className="font-bold">${fmt(sellLimitPx)}</span></div>
          </div>
          <div className="mt-2 text-[11px] text-muted-foreground">
            Why: highest-quality SPX {labelSide} contract whose cost ({dollars(perContractCost)}) fits a {dollars(effectiveBudget)} budget.
            {contracts > 1 && ` Sized to ${contracts}× for budget utilization.`}
          </div>
        </div>
      )}

      {/* THREE PICKS */}
      {!noAffordable && (
        <div className="mb-3 grid gap-2 sm:grid-cols-3">
          {renderPick("Best ROI", bestRoiPick, sideTone)}
          {renderPick("Best Balanced", bestBalancedPick, "text-foreground")}
          {renderPick("Best Affordable", bestAffordablePick, "text-muted-foreground")}
        </div>
      )}

      {/* TAKE-PROFIT LIMITS */}
      {!noAffordable && (
        <div className="rounded-md border border-border bg-background/40 p-2">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Sell-Limit Ladder (option price)
          </div>
          <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
            {[
              { label: "TP1", px: tp1Px, frac: 0.33 },
              { label: "TP2", px: tp2Px, frac: 0.66 },
              { label: "TP3", px: tp3Px, frac: 1.0 },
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
      )}
    </div>
  );
}

export default ProfitMaximizerPanel;
