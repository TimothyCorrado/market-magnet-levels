// Trade Validation Panel — surfaces the TradeValidationEngine output for
// 5–14 DTE SPY options. Shows bullish/bearish scores, recommendation,
// supporting reasons, most important level, invalidation and target.

import { useMemo } from "react";
import type { GexStructure } from "@/lib/gex-engine";
import { validateTrade, type ValidationFactor } from "@/lib/trade-validation";
import { useFuturesQuote } from "@/lib/useFuturesQuote";

type Props = {
  spot: number | null;
  spyGex: GexStructure | null;
  spxOnSpy: GexStructure | null;
  marketOpen: boolean;
};

export function TradeValidationPanel({ spot, spyGex, spxOnSpy, marketOpen }: Props) {
  const es = useFuturesQuote("ES=F", marketOpen);
  const vix = useFuturesQuote("^VIX", marketOpen);

  const esChange = es.data?.overnightPct ?? null;
  const vixChange = vix.data?.overnightPct ?? null;

  // Treat any non-RTH session as premarket for the engine's purposes; until
  // we have an intraday RTH-close confirmation feed, breaks are never
  // marked confirmed automatically.
  const session: "premarket" | "regular" = marketOpen ? "regular" : "premarket";
  const breakConfirmed = false;

  const result = useMemo(
    () =>
      validateTrade({
        spot,
        spyGex,
        spxOnSpy,
        esChange,
        vixChange,
        session,
        breakConfirmed,
      }),
    [spot, spyGex, spxOnSpy, esChange, vixChange, session, breakConfirmed],
  );

  const recColor =
    result.recommendation === "Calls Favored"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : result.recommendation === "Puts Favored"
        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
        : "border-border bg-secondary text-muted-foreground";

  return (
    <section className="rounded-lg border border-border bg-card p-3 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Trade Validation Engine</h3>
          <p className="text-[10.5px] text-muted-foreground">
            5–14 DTE SPY options · structure-driven bias
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <div className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${recColor}`}>
            {result.recommendation}
            {result.dataOk && result.recommendation !== "Neutral / No Edge" && (
              <span className="ml-1.5 opacity-80">{result.confidence}%</span>
            )}
          </div>
          {result.dataOk && (
            <div className="text-right text-[10px] font-mono leading-tight">
              <div>
                <span className="text-muted-foreground opacity-70">Directional Bias: </span>
                <span
                  className={
                    result.directionalBias === "Bullish"
                      ? "text-emerald-300"
                      : result.directionalBias === "Bearish"
                        ? "text-rose-300"
                        : "text-muted-foreground"
                  }
                >
                  {result.directionalBias}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground opacity-70">Trade Quality: </span>
                <span
                  className={
                    result.tradeQuality === "Good"
                      ? "text-emerald-300"
                      : result.tradeQuality === "Poor"
                        ? "text-rose-300"
                        : "text-amber-300"
                  }
                >
                  {result.tradeQuality}
                </span>
                {result.tradeQualityNote && (
                  <span className="text-muted-foreground"> · {result.tradeQualityNote}</span>
                )}
              </div>
            </div>
          )}
          <div className="text-right text-[10px] font-mono leading-tight text-muted-foreground">
            <div>
              <span className="opacity-70">Session: </span>
              <span
                className={
                  session === "premarket" ? "text-amber-300" : "text-emerald-300"
                }
              >
                {session === "premarket" ? "Premarket" : "Regular Hours"}
              </span>
            </div>
            <div>
              <span className="opacity-70">Break: </span>
              <span className={breakConfirmed ? "text-emerald-300" : "text-amber-300"}>
                {breakConfirmed ? "Confirmed" : "Unconfirmed"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {session === "premarket" && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-[10.5px] text-amber-300">
          Premarket Mode: Regular-hours confirmation required. Level-break penalties scaled 50%; flips
          will not trigger Calls / Puts Favored without confirmation.
        </div>
      )}

      {!result.dataOk ? (
        <div className="rounded-md border border-dashed border-border bg-secondary/40 p-3 text-[11px] text-muted-foreground">
          Data unavailable — need spot price and at least one of SPY / SPX structure to score a trade.
        </div>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <ScoreBar
              label="Bullish Bias"
              value={result.bull}
              raw={result.bullRaw}
              penalties={result.bullPenalties}
              tone="bull"
            />
            <ScoreBar
              label="Bearish Bias"
              value={result.bear}
              raw={result.bearRaw}
              penalties={result.bearPenalties}
              tone="bear"
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <ReasonList title="Reasons Supporting Calls" tone="bull" items={result.bullReasons} />
            <ReasonList title="Reasons Supporting Puts" tone="bear" items={result.bearReasons} />
          </div>

          {(() => {
            const useBear = result.recommendation === "Puts Favored";
            const rr = useBear ? result.bearRR : result.bullRR;
            const targetMissing = useBear
              ? result.bearTargetMissing
              : result.bullTargetMissing;
            const rrError = useBear ? result.bearRRError : result.bullRRError;
            const targetText = targetMissing
              ? useBear
                ? "No valid downside target found"
                : "No valid upside target found"
              : result.targetLevel != null
                ? result.targetLevel.toFixed(2)
                : "—";
            const fmtDist = (level: number | null) => {
              if (level == null || spot == null) return null;
              const d = level - spot;
              return `${d >= 0 ? "+" : ""}${d.toFixed(2)}`;
            };
            return (
              <div className="grid gap-2 text-[11px] sm:grid-cols-4">
                <KV
                  label="Most Important Level"
                  value={
                    result.mostImportantLevel
                      ? `${result.mostImportantLevel.price.toFixed(2)} · ${result.mostImportantLevel.label}`
                      : "—"
                  }
                  distance={fmtDist(result.mostImportantLevel?.price ?? null)}
                />
                <KV
                  label="Invalidation"
                  value={
                    result.invalidationLevel != null ? result.invalidationLevel.toFixed(2) : "—"
                  }
                  tone="bear"
                  distance={fmtDist(result.invalidationLevel)}
                />
                <KV
                  label="Target"
                  value={targetText}
                  tone={targetMissing ? "bear" : "bull"}
                  distance={targetMissing ? null : fmtDist(result.targetLevel)}
                />
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <div className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
                    Risk / Reward
                  </div>
                  {rr ? (
                    <div className="mt-0.5 space-y-0.5 font-mono text-[11px]">
                      <div>
                        <span className="text-muted-foreground">Reward: </span>
                        <span className="text-emerald-300">+{rr.reward.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Risk: </span>
                        <span className="text-rose-300">-{rr.risk.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">R:R: </span>
                        <span className="font-semibold">{rr.rr.toFixed(2)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-0.5 text-[11px] text-amber-300">
                      {rrError ?? "—"}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}


          <p className="text-[10.5px] text-muted-foreground">
            Weights: SPX structural levels (high) · SPY / ES / Net GEX (medium) · VIX direction (low).
            Recommendation requires score ≥ 40 and a ≥ 15-point edge over the opposite side, and
            survives risk/reward penalties; otherwise shows Neutral / No Edge.
          </p>
        </>
      )}
    </section>
  );
}

function ScoreBar({
  label,
  value,
  raw,
  penalties,
  tone,
}: {
  label: string;
  value: number;
  raw: number;
  penalties: number;
  tone: "bull" | "bear";
}) {
  const fill = tone === "bull" ? "bg-emerald-500" : "bg-rose-500";
  return (
    <div className="rounded-md border border-border bg-secondary/40 p-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono font-semibold">{value}</span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-background">
        <div className={`h-full ${fill}`} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </div>
      <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
        <span>Raw: {raw}</span>
        <span className={penalties < 0 ? "text-amber-300" : ""}>
          Penalties: {penalties}
        </span>
        <span className="text-foreground">Final: {value}</span>
      </div>
    </div>
  );
}

function ReasonList({
  title,
  tone,
  items,
}: {
  title: string;
  tone: "bull" | "bear";
  items: ValidationFactor[];
}) {
  const head =
    tone === "bull" ? "text-emerald-300" : "text-rose-300";
  return (
    <div className="rounded-md border border-border bg-secondary/40 p-2">
      <div className={`mb-1 text-[11px] font-semibold ${head}`}>{title}</div>
      {items.length === 0 ? (
        <div className="text-[11px] text-muted-foreground">No supporting factors.</div>
      ) : (
        <ul className="space-y-1 text-[11px]">
          {items.map((f, i) => {
            const isPenalty = f.penalty || f.weight < 0;
            const mark = isPenalty
              ? "text-amber-400"
              : tone === "bull"
                ? "text-emerald-400"
                : "text-rose-400";
            const weightColor = isPenalty ? "text-amber-400" : "text-muted-foreground";
            const sign = f.weight >= 0 ? "+" : "";
            return (
              <li key={i} className="flex items-start gap-1.5">
                <span className={mark}>{isPenalty ? "!" : "✓"}</span>
                <div className="flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className={isPenalty ? "text-amber-300" : undefined}>{f.label}</span>
                    <span className={`font-mono ${weightColor}`}>{sign}{f.weight}</span>
                  </div>
                  {f.detail && (
                    <div className="text-[10.5px] text-muted-foreground">{f.detail}</div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function KV({
  label,
  value,
  tone,
  distance,
}: {
  label: string;
  value: string;
  tone?: "bull" | "bear";
  distance?: string | null;
}) {
  const valueColor =
    tone === "bull" ? "text-emerald-300" : tone === "bear" ? "text-rose-300" : "text-foreground";
  const distColor = distance && distance.startsWith("+") ? "text-emerald-300" : "text-rose-300";
  return (
    <div className="rounded-md border border-border bg-secondary/40 p-2">
      <div className="text-[10.5px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={`mt-0.5 font-mono text-sm font-semibold ${valueColor}`}>{value}</div>
      {distance && (
        <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
          Distance: <span className={distColor}>{distance}</span>
        </div>
      )}
    </div>
  );
}

