// Market Structure Card — top-of-dashboard ITMatrix-style summary.
// Reads pre-computed metrics + the published window state so it stays in
// sync with the Strike Map, Gamma Pressure Map and TCC.

import { useEffect, useState } from "react";
import type { ExpirationMetrics } from "@/lib/expiration-engine";

type Props = {
  metrics: ExpirationMetrics;
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  });
}

function dominanceTone(score: number) {
  if (score >= 60) return "text-rose-300 border-rose-500/40 bg-rose-500/10";
  if (score >= 30) return "text-amber-300 border-amber-500/40 bg-amber-500/10";
  return "text-emerald-300 border-emerald-500/40 bg-emerald-500/10";
}

export function MarketStructureCard({ metrics }: Props) {
  const [structure, setStructure] = useState<any>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const tick = () => setStructure((window as any).__marketStructure ?? null);
    tick();
    const id = window.setInterval(tick, 1500);
    return () => window.clearInterval(id);
  }, []);

  const state: string | undefined = structure?.state;
  const breakout: { stay: number; up: number; down: number } | undefined =
    structure?.breakoutOdds;

  const dominanceText =
    metrics.dominanceLabel === "Magnet Driven"
      ? "Expect reversion toward major magnets."
      : metrics.dominanceLabel === "Gamma Driven"
        ? "Dealer hedging likely dominates price action."
        : "Expect interaction between walls and magnets.";

  const tone = dominanceTone(metrics.dominanceScore);

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
          Today's Market Structure
        </h2>
        <span className="font-mono text-xs text-muted-foreground">
          {metrics.ticker} · {metrics.expiration} · {metrics.dte}d
        </span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className={`rounded-lg border p-3 ${tone}`}>
          <div className="text-[10px] uppercase tracking-wider opacity-80">
            Gamma Dominance
          </div>
          <div className="font-mono text-2xl font-bold">{metrics.dominanceScore}%</div>
          <div className="text-[11px] font-medium">{metrics.dominanceLabel}</div>
        </div>
        <div className="rounded-lg border border-border bg-secondary/40 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Day Type
          </div>
          <div className="font-mono text-base font-bold text-foreground">
            {metrics.dayType}
          </div>
          <div className="text-[11px] text-muted-foreground">
            Confidence {metrics.dayTypeConfidence}%
          </div>
        </div>
        <div className="rounded-lg border border-border bg-secondary/40 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Gravity State
          </div>
          <div className="font-mono text-sm font-semibold text-foreground">
            {state ?? "—"}
          </div>
          {breakout && (
            <div className="mt-1 text-[10px] text-muted-foreground">
              Stay {breakout.stay}% · Up {breakout.up}% · Down {breakout.down}%
            </div>
          )}
        </div>
        <div className="rounded-lg border border-border bg-secondary/40 p-3">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Expected Move
          </div>
          <div className="font-mono text-base font-bold text-foreground">
            ±{fmt(metrics.expectedMove)}
          </div>
          <div className="text-[11px] text-muted-foreground">
            ATM straddle
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
        <KV label="Magnet" value={fmt(metrics.magnet)} />
        <KV label="Gamma Wall" value={fmt(metrics.gammaWall)} />
        <KV label="Call Wall" value={fmt(metrics.callWall)} />
        <KV label="Put Wall" value={fmt(metrics.putWall)} />
        <KV label="Strongest +Gamma" value={fmt(metrics.strongestPositiveGamma)} tone="pos" />
        <KV label="Strongest −Gamma" value={fmt(metrics.strongestNegativeGamma)} tone="neg" />
        <KV label="Gamma Flip Zone" value={fmt(metrics.gammaFlipZone)} />
        <KV label="Spot" value={fmt(metrics.price)} />
      </div>

      <p className="mt-3 text-[11px] text-muted-foreground">{dominanceText}</p>
    </section>
  );
}

function KV({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "pos" | "neg";
}) {
  const valueClass =
    tone === "pos"
      ? "text-emerald-300"
      : tone === "neg"
        ? "text-rose-300"
        : "text-foreground";
  return (
    <div className="flex flex-col rounded-md border border-border bg-secondary/30 px-2 py-1.5">
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      <span className={`font-mono text-sm font-semibold ${valueClass}`}>{value}</span>
    </div>
  );
}
