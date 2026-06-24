// Gamma Pressure Map v2 — driven entirely by GEX-engine output.
//
// Horizontal bars per strike:
//   • Right side (positive netGEX) → support pressure (green)
//   • Left  side (negative netGEX) → resistance pressure (red)
// Highlights gamma flip, top +GEX, top −GEX, and confluence strikes.

import { useMemo } from "react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import type { GexStructure } from "@/lib/gex-engine";
import { formatGEX } from "@/lib/gex-engine";

type Props = {
  structure: GexStructure | null;
  /** SPY-scale confluence strikes to highlight. */
  confluenceStrikes?: number[];
  /** Visible window: strikes above/below spot. */
  window?: number;
};

function fmt(n: number, d = 2) {
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

export function GammaPressureMap({
  structure,
  confluenceStrikes = [],
  window: w = 35,
}: Props) {
  const rows = useMemo(() => {
    if (!structure) return [];
    const sorted = structure.rows.slice().sort((a, b) => b.strike - a.strike);
    const above = sorted.filter((r) => r.strike > structure.spot).slice(-w);
    const below = sorted.filter((r) => r.strike <= structure.spot).slice(0, w);
    return [...above, ...below];
  }, [structure, w]);

  const scale = useMemo(() => {
    let m = 0;
    for (const r of rows) {
      const a = Math.abs(r.netGEX);
      if (a > m) m = a;
    }
    return m || 1;
  }, [rows]);

  const confSet = useMemo(() => new Set(confluenceStrikes.map((s) => +s.toFixed(2))), [
    confluenceStrikes,
  ]);

  if (!structure) {
    return (
      <section className="rounded-xl border border-border bg-card p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Gamma Pressure Map
        </h2>
        <p className="mt-1 text-[11px] text-muted-foreground">Awaiting chain…</p>
      </section>
    );
  }

  const { spot, gammaFlip, topPosStrike, topNegStrike, gammaWall, callWall, putWall } = structure;

  return (
    <section className="rounded-xl border border-border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Gamma Pressure Map
          </h2>
          <p className="text-[10px] text-muted-foreground">
            Net GEX per strike · green = support · red = resistance · full chain
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono">
          <Tag color="emerald" label={`Top + ${topPosStrike ?? "—"}`} />
          <Tag color="rose" label={`Top − ${topNegStrike ?? "—"}`} />
          <Tag color="sky" label={`Flip ${gammaFlip ?? "—"}`} />
        </div>
      </div>

      <div className="space-y-0.5">
        {rows.map((r) => {
          const isSpot = Math.abs(r.strike - spot) <= 0.51;
          const isFlip = gammaFlip != null && Math.abs(r.strike - gammaFlip) <= 0.51;
          const isConf = confSet.has(+r.strike.toFixed(2));
          const isTopPos = topPosStrike === r.strike;
          const isTopNeg = topNegStrike === r.strike;
          const isGW = gammaWall === r.strike;
          const isCW = callWall === r.strike;
          const isPW = putWall === r.strike;
          const pct = Math.min(1, Math.abs(r.netGEX) / scale);
          const w = Math.max(2, pct * 100);
          const isPos = r.netGEX >= 0;
          return (
            <HoverCard key={r.strike} openDelay={120}>
              <HoverCardTrigger asChild>
                <div
                  className={`flex items-center gap-1 text-[10px] font-mono ${
                    isSpot ? "ring-1 ring-primary/60 rounded" : ""
                  } ${isConf ? "bg-amber-500/5" : ""}`}
                >
                  {/* Left = negative (resistance) */}
                  <div className="flex flex-1 justify-end">
                    {!isPos && (
                      <div
                        className="h-3 rounded-l-sm bg-rose-500/70"
                        style={{ width: `${w}%` }}
                      />
                    )}
                  </div>

                  <div
                    className={`w-16 shrink-0 text-center ${
                      isSpot
                        ? "text-primary font-bold"
                        : isFlip
                          ? "text-sky-300 font-semibold"
                          : "text-foreground"
                    }`}
                  >
                    {r.strike}
                    {isSpot && <span className="ml-1 text-[8px] uppercase">●</span>}
                  </div>

                  {/* Right = positive (support) */}
                  <div className="flex flex-1">
                    {isPos && (
                      <div
                        className="h-3 rounded-r-sm bg-emerald-500/70"
                        style={{ width: `${w}%` }}
                      />
                    )}
                  </div>

                  <div className="w-14 shrink-0 text-right text-muted-foreground">
                    {formatGEX(r.netGEX)}
                  </div>

                  <div className="flex w-20 shrink-0 items-center justify-end gap-0.5">
                    {isGW && <Pill text="GW" color="violet" />}
                    {isCW && <Pill text="CW" color="rose" />}
                    {isPW && <Pill text="PW" color="emerald" />}
                    {isTopPos && <Pill text="+" color="emerald" />}
                    {isTopNeg && <Pill text="−" color="rose" />}
                    {isConf && <Pill text="CF" color="amber" />}
                  </div>
                </div>
              </HoverCardTrigger>
              <HoverCardContent className="w-64 text-xs">
                <div className="mb-1 flex items-center justify-between">
                  <span className="font-mono font-semibold">Strike {r.strike}</span>
                  <span className="text-[10px] text-muted-foreground">{r.source}</span>
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px]">
                  <span className="text-muted-foreground">Call OI</span>
                  <span className="text-right font-mono">{r.callOI.toLocaleString()}</span>
                  <span className="text-muted-foreground">Put OI</span>
                  <span className="text-right font-mono">{r.putOI.toLocaleString()}</span>
                  <span className="text-muted-foreground">Call γ</span>
                  <span className="text-right font-mono">{r.callGamma.toExponential(2)}</span>
                  <span className="text-muted-foreground">Put γ</span>
                  <span className="text-right font-mono">{r.putGamma.toExponential(2)}</span>
                  <span className="text-muted-foreground">Call GEX</span>
                  <span className="text-right font-mono text-emerald-300">
                    {formatGEX(r.callGEX)}
                  </span>
                  <span className="text-muted-foreground">Put GEX</span>
                  <span className="text-right font-mono text-rose-300">
                    {formatGEX(r.putGEX)}
                  </span>
                  <span className="text-muted-foreground font-semibold">Net GEX</span>
                  <span
                    className={`text-right font-mono font-semibold ${
                      r.netGEX > 0 ? "text-emerald-300" : "text-rose-300"
                    }`}
                  >
                    {formatGEX(r.netGEX)}
                  </span>
                </div>
                <p className="mt-2 text-[10px] text-muted-foreground">
                  Spot ${fmt(spot)} · dist {(((r.strike - spot) / spot) * 100).toFixed(2)}%
                </p>
              </HoverCardContent>
            </HoverCard>
          );
        })}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
        <span>Legend:</span>
        <Pill text="GW" color="violet" /> <span>Gamma Wall</span>
        <Pill text="CW" color="rose" /> <span>Call Wall</span>
        <Pill text="PW" color="emerald" /> <span>Put Wall</span>
        <Pill text="CF" color="amber" /> <span>Confluence</span>
      </div>
    </section>
  );
}

function Tag({ color, label }: { color: string; label: string }) {
  const tones: Record<string, string> = {
    emerald: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
    rose: "border-rose-500/40 bg-rose-500/10 text-rose-200",
    sky: "border-sky-500/40 bg-sky-500/10 text-sky-200",
  };
  return (
    <span className={`rounded-md border px-1.5 py-0.5 ${tones[color] ?? ""}`}>{label}</span>
  );
}

function Pill({ text, color }: { text: string; color: string }) {
  const tones: Record<string, string> = {
    violet: "bg-violet-500/30 text-violet-100",
    rose: "bg-rose-500/30 text-rose-100",
    emerald: "bg-emerald-500/30 text-emerald-100",
    amber: "bg-amber-500/30 text-amber-100",
    sky: "bg-sky-500/30 text-sky-100",
  };
  return (
    <span
      className={`inline-flex h-3.5 min-w-[18px] items-center justify-center rounded px-1 text-[9px] font-bold ${
        tones[color] ?? ""
      }`}
    >
      {text}
    </span>
  );
}
