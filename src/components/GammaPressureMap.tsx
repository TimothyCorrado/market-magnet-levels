// Gamma Pressure Map v1 — dealer-pressure ladder UI.
// Renders above the existing Market Map. Reads from window.__marketStructure
// for Floor/Gravity/Ceiling so it stays in lockstep with the Strike Map.

import { useEffect, useMemo, useRef } from "react";
import type { StrikeRow } from "@/lib/options.functions";
import {
  buildGammaPressureMap,
  type GammaPressureResult,
  type StrikePressure,
  type TradeZone,
} from "@/lib/gamma-pressure";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";

type Props = {
  price: number;
  strikes: StrikeRow[];
  visibleStrikes?: number[];
  callWall?: number | null;
  putWall?: number | null;
  magnet?: number | null;
  gammaWall?: number | null;
  spx?: {
    callWall?: number | null;
    putWall?: number | null;
    magnet?: number | null;
    gammaWall?: number | null;
  } | null;
};

// Module-scoped previous snapshot, used for stability + reversal logic.
let PREV_RESULT: GammaPressureResult | null = null;

export function GammaPressureMap(props: Props) {
  const ms: any =
    typeof window !== "undefined" ? (window as any).__marketStructure ?? null : null;

  const result = useMemo<GammaPressureResult>(() => {
    const visibleStrikes = props.visibleStrikes?.length ? props.visibleStrikes : undefined;
    const res = buildGammaPressureMap({
      price: props.price,
      strikes: props.strikes,
      visibleStrikes,
      callWall: props.callWall,
      putWall: props.putWall,
      magnet: props.magnet,
      gammaWall: props.gammaWall,
      spxCallWall: props.spx?.callWall ?? null,
      spxPutWall: props.spx?.putWall ?? null,
      spxGammaWall: props.spx?.gammaWall ?? null,
      spxMagnet: props.spx?.magnet ?? null,
      floor: ms?.floor ? { low: ms.floor.low, high: ms.floor.high } : null,
      gravity: ms?.gravityZone
        ? {
            low: ms.gravityZone.low,
            high: ms.gravityZone.high,
            center: ms.gravityCenter ?? (ms.gravityZone.low + ms.gravityZone.high) / 2,
          }
        : null,
      ceiling: ms?.ceiling ? { low: ms.ceiling.low, high: ms.ceiling.high } : null,
      previous: PREV_RESULT,
    });
    return res;
  }, [
    props.price,
    props.strikes,
    props.visibleStrikes,
    props.callWall,
    props.putWall,
    props.magnet,
    props.gammaWall,
    props.spx?.callWall,
    props.spx?.putWall,
    props.spx?.magnet,
    props.spx?.gammaWall,
    ms?.gravityCenter,
    ms?.floor?.low,
    ms?.floor?.high,
    ms?.ceiling?.low,
    ms?.ceiling?.high,
  ]);

  // Publish for AI Review + persist for next render's "previous" comparison.
  const stored = useRef<GammaPressureResult | null>(null);
  useEffect(() => {
    stored.current = result;
    PREV_RESULT = result;
    (window as any).__gammaPressureMap = result;
  }, [result]);

  // Conflict with Market Structure?
  const conflict = useMemo(() => {
    if (!ms?.gravityZone || !result.strongestResistance) return null;
    const r = result.strongestResistance.strike;
    if (r >= ms.gravityZone.low && r <= ms.gravityZone.high) {
      return `Strongest resistance ${r} sits inside gravity ${ms.gravityZone.low}-${ms.gravityZone.high}.`;
    }
    return null;
  }, [ms, result]);

  // Sort descending (highest strike on top) like the Strike Map.
  const rowsDesc = useMemo(() => result.rows.slice().sort((a, b) => b.strike - a.strike), [result.rows]);
  const topSupSet = new Set(result.topSupports.map((r) => r.strike));
  const topResSet = new Set(result.topResistances.map((r) => r.strike));

  return (
    <section className="rounded-lg border border-border bg-card p-3 sm:p-4">
      <header className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">⚡ Gamma Pressure Map</h2>
        <p className="text-[11px] text-muted-foreground">
          Dealer-pressure support / resistance from gamma, OI, SPX confirmation & wall confluence.
        </p>
      </header>

      <TopSummaryBar result={result} />

      {conflict && (
        <div className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
          ⚠ Pressure Conflict — {conflict}
        </div>
      )}

      <BiasRow result={result} />

      <div className="mt-3 overflow-hidden rounded-md border border-border/60">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center bg-muted/30 px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
          <span>Support Pressure ◀</span>
          <span className="px-3 text-center">Strike</span>
          <span className="text-right">▶ Resistance Pressure</span>
        </div>
        <div>
          {rowsDesc.map((r) => (
            <PressureRow
              key={r.strike}
              row={r}
              price={props.price}
              isTopSupport={topSupSet.has(r.strike)}
              isTopResistance={topResSet.has(r.strike)}
            />
          ))}
        </div>
      </div>

      <Legend />
    </section>
  );
}

function TopSummaryBar({ result }: { result: GammaPressureResult }) {
  const z = tradeZoneTone(result.tradeZone);
  return (
    <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
      <Cell label="Price" value={result.price.toFixed(2)} tone="text-foreground" />
      <Cell
        label="Strongest Support"
        value={result.strongestSupport ? `${result.strongestSupport.strike}` : "—"}
        tone="text-bull"
      />
      <Cell
        label="Strongest Resistance"
        value={result.strongestResistance ? `${result.strongestResistance.strike}` : "—"}
        tone="text-bear"
      />
      <Cell
        label="Pressure Bias"
        value={result.pressureBias}
        tone={
          result.pressureBias === "Bullish"
            ? "text-bull"
            : result.pressureBias === "Bearish"
              ? "text-bear"
              : "text-magnet"
        }
        sub={`conf ${result.biasConfidence}`}
      />
      <Cell
        label="Trade Zone"
        value={result.tradeZone}
        tone={z.tone}
        sub={result.tradeZoneReason}
        cls={z.bg}
      />
    </div>
  );
}

function BiasRow({ result }: { result: GammaPressureResult }) {
  const s = result.stability;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border/60 bg-background/40 px-3 py-1.5 text-[11px]">
      <span className="text-muted-foreground">Stability:</span>
      <DriftPill label="Gravity" v={s.gravityCenter} />
      <DriftPill label="Support" v={s.supportDrift} />
      <DriftPill label="Resistance" v={s.resistanceDrift} />
      <span className="ml-auto text-muted-foreground">Early Warning:</span>
      <span
        className={`font-mono ${
          result.earlyWarning === "Bullish Drift"
            ? "text-bull"
            : result.earlyWarning === "Bearish Drift"
              ? "text-bear"
              : "text-muted-foreground"
        }`}
        title={result.earlyWarningReason}
      >
        {result.earlyWarning}
      </span>
    </div>
  );
}

function DriftPill({ label, v }: { label: string; v: string }) {
  const arrow = v === "rising" ? "↑" : v === "falling" ? "↓" : v === "stable" ? "→" : "·";
  const tone =
    v === "rising"
      ? "text-bull"
      : v === "falling"
        ? "text-bear"
        : v === "stable"
          ? "text-muted-foreground"
          : "text-muted-foreground/60";
  return (
    <span className={`font-mono ${tone}`}>
      {label} {arrow}
    </span>
  );
}

function Cell({
  label,
  value,
  tone,
  sub,
  cls,
}: {
  label: string;
  value: string;
  tone: string;
  sub?: string;
  cls?: string;
}) {
  return (
    <div className={`rounded-md border border-border/60 bg-background/40 p-2 ${cls ?? ""}`}>
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-bold ${tone}`}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-[10px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

function PressureRow({
  row,
  price,
  isTopSupport,
  isTopResistance,
}: {
  row: StrikePressure;
  price: number;
  isTopSupport: boolean;
  isTopResistance: boolean;
}) {
  const isPrice = Math.abs(row.strike - price) < 0.5;
  const supW = `${(row.support / 10) * 100}%`;
  const resW = `${(row.resistance / 10) * 100}%`;
  const zoneTag =
    row.zone === "floor"
      ? "FL"
      : row.zone === "ceiling"
        ? "CE"
        : row.zone === "gravity"
          ? "GR"
          : "";
  const zoneTone =
    row.zone === "floor"
      ? "text-bull"
      : row.zone === "ceiling"
        ? "text-bear"
        : row.zone === "gravity"
          ? "text-magnet"
          : "text-muted-foreground";

  const supBright = isTopSupport ? "bg-emerald-500/80" : row.support > 5 ? "bg-emerald-500/55" : "bg-emerald-500/25";
  const resBright = isTopResistance ? "bg-rose-500/80" : row.resistance > 5 ? "bg-rose-500/55" : "bg-rose-500/25";

  return (
    <HoverCard openDelay={120}>
      <HoverCardTrigger asChild>
        <div
          className={`grid grid-cols-[1fr_auto_1fr] items-center gap-1 border-t border-border/40 px-1.5 py-1 text-[11px] ${
            isPrice ? "bg-primary/15" : "hover:bg-muted/20"
          }`}
        >
          {/* Support bar (right-aligned, grows left) */}
          <div className="relative h-4">
            <div
              className={`absolute right-0 top-0 h-full rounded-l-sm ${supBright}`}
              style={{ width: supW }}
            />
            <div className="absolute right-1 top-1/2 -translate-y-1/2 font-mono text-[10px] text-foreground/80">
              {row.support.toFixed(1)}
            </div>
          </div>

          {/* Strike */}
          <div className="flex min-w-[88px] items-center justify-center gap-1 px-2 font-mono">
            <span className={`font-semibold ${isPrice ? "text-primary" : "text-foreground"}`}>
              {row.strike}
            </span>
            {zoneTag && <span className={`text-[9px] ${zoneTone}`}>{zoneTag}</span>}
            {row.isGammaWall && <span className="text-[9px] text-magnet">γ</span>}
            {row.isMagnet && <span className="text-[9px] text-magnet">🧲</span>}
            {row.spxConfirmed && <span className="text-[9px] text-primary">SPX✓</span>}
            {row.trend === "strengthening" && <span className="text-[9px] text-bull">↑</span>}
            {row.trend === "weakening" && <span className="text-[9px] text-bear">↓</span>}
          </div>

          {/* Resistance bar (grows right) */}
          <div className="relative h-4">
            <div
              className={`absolute left-0 top-0 h-full rounded-r-sm ${resBright}`}
              style={{ width: resW }}
            />
            <div className="absolute left-1 top-1/2 -translate-y-1/2 font-mono text-[10px] text-foreground/80">
              {row.resistance.toFixed(1)}
            </div>
          </div>
        </div>
      </HoverCardTrigger>
      <HoverCardContent side="top" className="w-72 text-xs">
        <div className="mb-1 font-mono font-semibold">Strike {row.strike}</div>
        <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
          <div>
            <span className="text-bull">Support </span>
            {row.support.toFixed(2)}/10
          </div>
          <div>
            <span className="text-bear">Resistance </span>
            {row.resistance.toFixed(2)}/10
          </div>
          <div className="col-span-2">
            <span className="text-muted-foreground">Net </span>
            <span className={row.net >= 0 ? "text-bull" : "text-bear"}>
              {row.net >= 0 ? "+" : ""}
              {row.net.toFixed(2)}
            </span>
          </div>
        </div>
        {row.contributors.length > 0 && (
          <div className="mt-2 text-[11px]">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Contributors
            </div>
            <div>{row.contributors.join(" · ")}</div>
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}

function tradeZoneTone(z: TradeZone): { tone: string; bg: string } {
  switch (z) {
    case "CALL WATCH":
      return { tone: "text-bull", bg: "border-bull/50 bg-bull/10" };
    case "PUT WATCH":
      return { tone: "text-bear", bg: "border-bear/50 bg-bear/10" };
    case "BREAKOUT WATCH":
      return { tone: "text-primary", bg: "border-primary/50 bg-primary/10" };
    case "REVERSAL WATCH":
      return { tone: "text-magnet", bg: "border-magnet/50 bg-magnet/10" };
    default:
      return { tone: "text-muted-foreground", bg: "" };
  }
}

function Legend() {
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
      <span><span className="text-bull">FL</span> Floor</span>
      <span><span className="text-magnet">GR</span> Gravity</span>
      <span><span className="text-bear">CE</span> Ceiling</span>
      <span><span className="text-magnet">γ</span> Gamma Wall</span>
      <span><span className="text-magnet">🧲</span> Magnet</span>
      <span><span className="text-primary">SPX✓</span> SPX Confirmed</span>
      <span>Bigger / brighter bar = stronger pressure. Hover a row for contributors.</span>
    </div>
  );
}
