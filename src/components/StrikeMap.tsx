// StrikeMap v3.6 — Institutional strike map (combined-pressure bars,
// cluster badges, directional-pull arrows, quick-read header).
//
// All scoring lives in src/lib/strike-map.ts so MarketMap / TCC / AI Review
// can consume the same object.

import { useEffect, useMemo } from "react";
import {
  buildInstitutionalStrikeMap,
  type ScoredLike,
  type StrikeMapResult,
} from "@/lib/strike-map";
import type { WallAgreementResult } from "@/lib/wall-agreement";

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n as number)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

type Props = {
  ticker: string;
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
  gammaHitRate: number | null; // 0..100
  magnetHitRate: number | null; // 0..100
};

export function StrikeMap(props: Props) {
  const map: StrikeMapResult = useMemo(
    () =>
      buildInstitutionalStrikeMap({
        price: props.price,
        visibleRows: props.visibleRows,
        spyLevels: props.spyLevels,
        spxLevelsSpyEq: props.spxLevelsSpyEq,
        spxMarks: props.spxMarks ?? [],
        esPriceSpyEq: props.esPriceSpyEq,
        wallAgreement: props.wallAgreement,
        history: {
          gammaHitRate: props.gammaHitRate,
          magnetHitRate: props.magnetHitRate,
        },
        ticker: props.ticker,
      }),
    [
      props.ticker,
      props.price,
      props.visibleRows,
      props.spyLevels,
      props.spxLevelsSpyEq,
      props.spxMarks,
      props.esPriceSpyEq,
      props.wallAgreement,
      props.gammaHitRate,
      props.magnetHitRate,
    ],
  );

  // Publish for consistency-check + AI Review.
  useEffect(() => {
    if (typeof window === "undefined") return;
    (window as any).__strikeMap = {
      version: "3.7.0",
      ticker: props.ticker,
      price: props.price,
      primarySupport: map.primarySupport,
      primaryResistance: map.primaryResistance,
      magnet: map.magnet,
      gammaWall: map.gammaWall,
      pull: map.pull,
      topSupport: map.topSupport,
      topResistance: map.topResistance,
      magnetCluster: map.magnetCluster,
      marketStructure: map.marketStructure,
      topTen: map.diagnostics.topTen,
      missingLabels: map.diagnostics.missingLabels,
      weightsUsed: map.diagnostics.weightsUsed,
      generatedAtUtc: new Date().toISOString(),
    };
    // Single shared market structure object (Floor / Gravity / Ceiling).
    (window as any).__marketStructure = {
      version: "3.7.0",
      ticker: props.ticker,
      price: props.price,
      ...map.marketStructure,
      pull: map.pull,
      generatedAtUtc: new Date().toISOString(),
    };
  }, [map, props.ticker, props.price]);

  // Row at or below current price (price line inserted just above it).
  const rowsDesc = useMemo(
    () => [...map.bins].sort((a, b) => b.strike - a.strike),
    [map.bins],
  );
  const priceRowIdx = useMemo(() => {
    for (let i = 0; i < rowsDesc.length; i++) {
      if (rowsDesc[i].strike <= props.price) return i;
    }
    return rowsDesc.length;
  }, [rowsDesc, props.price]);

  const pullArrow =
    map.pull.direction === "Bullish" ? "⬆" : map.pull.direction === "Bearish" ? "⬇" : "·";
  const pullTone =
    map.pull.direction === "Bullish"
      ? "text-bull"
      : map.pull.direction === "Bearish"
        ? "text-bear"
        : "text-muted-foreground";

  const ms = map.marketStructure;
  const zoneLabel = (z: { low: number; high: number } | null) =>
    !z ? "—" : z.low === z.high ? fmt(z.low) : `${fmt(z.low)}–${fmt(z.high)}`;

  const setupLean = (() => {
    if (ms.gravityZone) {
      if (props.price < ms.gravityZone.low) {
        return `Call lean → gravity ${zoneLabel(ms.gravityZone)}${ms.ceiling ? `, then ${fmt(ms.ceiling.low)}` : ""}`;
      }
      if (props.price > ms.gravityZone.high) {
        return `Put lean → gravity ${zoneLabel(ms.gravityZone)}${ms.floor ? `, then ${fmt(ms.floor.high)}` : ""}`;
      }
      return `Inside gravity ${zoneLabel(ms.gravityZone)} — pin/breakout`;
    }
    return "No gravity zone — wait for setup";
  })();

  const stateToneClass =
    ms.stateTone === "bull"
      ? "border-bull/50 bg-bull/10 text-bull"
      : ms.stateTone === "bear"
        ? "border-bear/50 bg-bear/10 text-bear"
        : ms.stateTone === "magnet"
          ? "border-magnet/60 bg-magnet/15 text-magnet"
          : "border-border bg-secondary/40 text-foreground";

  return (
    <div className="rounded-lg border border-border bg-card p-3">
      {/* ── v4.0 MARKET STRUCTURE SUMMARY (primary 3-second read) ──────── */}
      <div className={`mb-3 rounded-lg border-2 p-3 ${stateToneClass}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wider opacity-75">Market Structure</div>
            <div className="text-lg font-bold leading-tight">
              {ms.stateIcon} {ms.state}
            </div>
          </div>
          <div className="text-right text-[11px] opacity-90">
            <div className="font-mono">Gravity {zoneLabel(ms.gravityZone)}</div>
            {ms.gravityCenter != null && (
              <div className="text-[10px] opacity-70">center {fmt(ms.gravityCenter)}</div>
            )}
          </div>
        </div>
        <div className="mt-2 grid gap-1.5 text-[11px] sm:grid-cols-3">
          <div>
            <div className="text-[9px] uppercase opacity-70">Floor</div>
            <div className="font-mono font-semibold">{zoneLabel(ms.floor)}</div>
          </div>
          <div>
            <div className="text-[9px] uppercase opacity-70">Ceiling</div>
            <div className="font-mono font-semibold">{zoneLabel(ms.ceiling)}</div>
          </div>
          <div>
            <div className="text-[9px] uppercase opacity-70">Likely Path</div>
            <div className="font-mono text-[11px]">{ms.likelyPath ?? "—"}</div>
          </div>
        </div>
        {/* Breakout odds */}
        <div className="mt-2 grid grid-cols-3 gap-1 text-[10px]">
          <OddCell label="Stay" pct={ms.breakoutOdds.stay} tone="bg-magnet/30 text-magnet" />
          <OddCell label="Break Up" pct={ms.breakoutOdds.up} tone="bg-bull/30 text-bull" />
          <OddCell label="Break Down" pct={ms.breakoutOdds.down} tone="bg-bear/30 text-bear" />
        </div>
        {ms.breakoutOdds.factors.length > 0 && (
          <div className="mt-1 text-[9px] opacity-70">
            {ms.breakoutOdds.factors.slice(0, 4).join(" · ")}
          </div>
        )}
      </div>

      {/* QUICK-READ HEADER — FLOOR / GRAVITY / CEILING zone tiles */}
      <div className="mb-2 grid gap-1.5 sm:grid-cols-3">
        <ZoneCell
          icon="🟢"
          label="FLOOR"
          value={zoneLabel(ms.floor)}
          strength={ms.floor?.strength ?? null}
          tone="border-bull/50 bg-bull/10 text-bull"
        />
        <ZoneCell
          icon="🧲"
          label="GRAVITY"
          value={zoneLabel(ms.gravityZone)}
          strength={ms.gravityZone?.strength ?? null}
          tone="border-magnet/60 bg-magnet/15 text-magnet"
          big
        />
        <ZoneCell
          icon="🔴"
          label="CEILING"
          value={zoneLabel(ms.ceiling)}
          strength={ms.ceiling?.strength ?? null}
          tone="border-bear/50 bg-bear/10 text-bear"
        />
      </div>

      {/* OI MAGNET vs GRAVITY (compact strip) */}
      <div className="mb-2 grid gap-1.5 rounded-md border border-primary/20 bg-background/50 p-2 text-[11px] sm:grid-cols-2">
        <div>
          <div className="text-[9px] uppercase text-muted-foreground">OI Magnet</div>
          <div className="font-mono text-sm">
            {ms.oiMagnet != null ? fmt(ms.oiMagnet) : "—"}
            {!ms.oiMagnetAgreesWithGravity && ms.oiMagnet != null && ms.gravityZone && (
              <span className="ml-2 rounded bg-bear/15 px-1 py-0.5 text-[9px] text-bear">
                ≠ gravity ({ms.oiMagnetVsGravityPct != null ? `${ms.oiMagnetVsGravityPct > 0 ? "+" : ""}${ms.oiMagnetVsGravityPct}%` : ""})
              </span>
            )}
          </div>
        </div>
        <div>
          <div className="text-[9px] uppercase text-muted-foreground">Setup Lean</div>
          <div className={`font-mono text-[11px] font-bold ${pullTone}`}>
            {pullArrow} {setupLean}
          </div>
        </div>
      </div>
      {!ms.oiMagnetAgreesWithGravity && ms.oiMagnet != null && ms.gravityZone && (
        <div className="mb-2 rounded border border-bear/30 bg-bear/5 p-1.5 text-[10px] text-bear">
          ⚠ OI Magnet {fmt(ms.oiMagnet)} differs from institutional gravity {zoneLabel(ms.gravityZone)} —
          combined pressure favours the gravity zone.
        </div>
      )}

      {/* CLUSTER BADGES */}
      <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        {map.topResistance.map((c) => (
          <span
            key={`r-${c.strike}`}
            className="rounded border border-bear/40 bg-bear/10 px-1.5 py-0.5 text-bear"
            title={c.contributors.map((x) => x.label).join(" · ")}
          >
            🔥 Resistance {fmt(c.strike)} · {c.strength.toFixed(1)}/10 ·{" "}
            {c.contributorCount}
          </span>
        ))}
        {map.magnetCluster && (
          <span
            className="rounded border border-magnet/50 bg-magnet/15 px-1.5 py-0.5 text-magnet"
            title={map.magnetCluster.contributors.map((x) => x.label).join(" · ")}
          >
            🧲 Magnet {fmt(map.magnetCluster.strike)} ·{" "}
            {map.magnetCluster.strength.toFixed(1)}/10 ·{" "}
            {map.magnetCluster.contributorCount}
          </span>
        )}
        {map.topSupport.map((c) => (
          <span
            key={`s-${c.strike}`}
            className="rounded border border-bull/40 bg-bull/10 px-1.5 py-0.5 text-bull"
            title={c.contributors.map((x) => x.label).join(" · ")}
          >
            🟢 Support {fmt(c.strike)} · {c.strength.toFixed(1)}/10 ·{" "}
            {c.contributorCount}
          </span>
        ))}
        {map.pull.direction !== "Neutral" && map.pull.target != null && (
          <span className={`rounded border px-1.5 py-0.5 ${
            map.pull.direction === "Bullish" ? "border-bull/40 bg-bull/10 text-bull" : "border-bear/40 bg-bear/10 text-bear"
          }`}>
            {pullArrow} Pull toward {fmt(map.pull.target)} · {map.pull.strength.toFixed(1)}/10
          </span>
        )}
      </div>

      {/* BARS */}
      <div className="font-mono text-xs">
        {rowsDesc.map((b, idx) => {
          const supW = (b.supportScore / 10) * 100;
          const resW = (b.resistanceScore / 10) * 100;
          const isWeak = b.totalScore < 2;
          const isTopSup = map.topSupport.some((c) => c.strike === b.strike);
          const isTopRes = map.topResistance.some((c) => c.strike === b.strike);
          const isMagnet = map.magnetCluster?.strike === b.strike;
          const ringClass = isTopRes
            ? "ring-1 ring-bear/60"
            : isTopSup
              ? "ring-1 ring-bull/60"
              : isMagnet
                ? "ring-1 ring-magnet/60"
                : "";
          const tip =
            `Strike ${fmt(b.strike)}\n` +
            `Total ${b.totalScore.toFixed(1)}/10 · Sup ${b.supportScore.toFixed(1)}/10 · Res ${b.resistanceScore.toFixed(1)}/10 · Pull ${b.pullScore.toFixed(1)}/10\n` +
            `Cluster: ${b.clusterType}\n` +
            `Distance ${b.distancePct >= 0 ? "+" : ""}${b.distancePct.toFixed(2)}%\n` +
            `Contributors:\n` +
            b.contributors.map((c) => `  · ${c.label} (w ${c.weight.toFixed(2)})`).join("\n") +
            `\nWeights: SPY ${(b.weights.spy * 100).toFixed(0)}% · SPX ${(b.weights.spx * 100).toFixed(0)}% · Gamma ${(b.weights.gamma * 100).toFixed(0)}% · Magnet ${(b.weights.magnet * 100).toFixed(0)}% · Futures ${(b.weights.futures * 100).toFixed(0)}% · Wall ${(b.weights.wallAgreement * 100).toFixed(0)}% · Hist ×${b.weights.historical.toFixed(2)}`;

          // Build label chips. Always render — never suppress.
          const chips = b.contributors.slice(0, 4);
          const more = b.contributors.length - chips.length;

          return (
            <div key={b.strike}>
              {idx === priceRowIdx && <PriceLine price={props.price} pullArrow={pullArrow} pullTone={pullTone} />}
              <div
                className={`grid grid-cols-[1fr_92px_1fr] items-center gap-2 rounded py-1 hover:bg-secondary/30 ${ringClass} ${isWeak ? "opacity-40" : ""}`}
                title={tip}
              >
                {/* Support bar (green, right-aligned) */}
                <div className="flex h-4 items-center justify-end gap-1">
                  {b.supportScore >= 1 && (
                    <span className="text-[10px] text-bull">{b.supportScore.toFixed(1)}</span>
                  )}
                  <div className="h-full bg-bull/80" style={{ width: `${supW}%` }} />
                </div>
                {/* Strike + magnet indicator */}
                <div className="flex flex-col items-center justify-center">
                  <span className={`tabular-nums ${isMagnet ? "text-magnet font-bold" : ""}`}>
                    {fmt(b.strike)}
                  </span>
                  {b.pullScore >= 1 && (
                    <span className="text-[9px] text-magnet">🧲 {b.pullScore.toFixed(1)}</span>
                  )}
                </div>
                {/* Resistance bar (red, left-aligned) */}
                <div className="flex h-4 items-center gap-1">
                  <div className="h-full bg-bear/80" style={{ width: `${resW}%` }} />
                  {b.resistanceScore >= 1 && (
                    <span className="text-[10px] text-bear">{b.resistanceScore.toFixed(1)}</span>
                  )}
                </div>
              </div>
              {chips.length > 0 && (
                <div
                  className={`flex flex-wrap justify-center gap-1 pb-1 ${
                    b.totalScore >= 3 || isTopSup || isTopRes || isMagnet
                      ? ""
                      : "max-h-0 overflow-hidden opacity-0 transition-all hover:max-h-12 hover:opacity-100"
                  }`}
                >
                  {chips.map((c, i) => {
                    // Hierarchy: SPX/SPY walls and Wall Clusters are primary;
                    // raw OI is secondary (smaller, muted).
                    const isSecondary = /OI$/.test(String(c.label));
                    return (
                      <span
                        key={`${b.strike}-${i}-${c.label}`}
                        className={`rounded px-1.5 text-[10px] ${
                          isSecondary ? "opacity-60" : ""
                        } ${
                          c.side === "support"
                            ? "bg-bull/15 text-bull"
                            : c.side === "resistance"
                              ? "bg-bear/15 text-bear"
                              : "bg-magnet/20 text-magnet"
                        }`}
                      >
                        {c.label}
                      </span>
                    );
                  })}
                  {more > 0 && (
                    <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground">
                      +{more}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {priceRowIdx === rowsDesc.length && (
          <PriceLine price={props.price} pullArrow={pullArrow} pullTone={pullTone} />
        )}
        {rowsDesc.length === 0 && (
          <div className="py-6 text-center text-muted-foreground">
            No strikes in selected range.
          </div>
        )}
      </div>

      {/* LEGEND */}
      <div className="mt-2 flex flex-wrap gap-3 border-t border-border pt-2 text-[10px] uppercase tracking-wider text-muted-foreground">
        <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bull" /> Support</span>
        <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bear" /> Resistance</span>
        <span className="flex items-center gap-1"><span className="h-2 w-3 bg-primary" /> Price</span>
        <span className="flex items-center gap-1"><span className="h-2 w-3 bg-magnet" /> Magnet/Gamma</span>
        <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bear/60 ring-1 ring-bear" /> Inst. Resistance</span>
        <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bull/60 ring-1 ring-bull" /> Inst. Support</span>
      </div>
    </div>
  );
}

function HeaderCell({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className="rounded border border-border bg-muted/40 p-1.5">
      <div className="text-[9px] uppercase text-muted-foreground">{label}</div>
      <div className={`font-mono text-sm font-bold ${tone}`}>{value}</div>
    </div>
  );
}

function ZoneCell({
  icon, label, value, strength, tone, big,
}: {
  icon: string; label: string; value: string; strength: number | null; tone: string; big?: boolean;
}) {
  return (
    <div className={`rounded border-2 p-2 ${tone} ${big ? "ring-1 ring-magnet/40" : ""}`}>
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider opacity-80">
        <span>{icon} {label}</span>
        {strength != null && <span className="font-mono">{strength.toFixed(1)}/10</span>}
      </div>
      <div className={`font-mono font-bold ${big ? "text-lg" : "text-base"}`}>{value}</div>
    </div>
  );
}

function OddCell({ label, pct, tone }: { label: string; pct: number; tone: string }) {
  return (
    <div className="rounded bg-background/40 p-1">
      <div className="flex items-center justify-between text-[9px] uppercase opacity-75">
        <span>{label}</span>
        <span className="font-mono font-bold">{pct}%</span>
      </div>
      <div className="mt-0.5 h-1 w-full rounded bg-muted">
        <div className={`h-full rounded ${tone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function PriceLine({ price, pullArrow, pullTone }: { price: number; pullArrow: string; pullTone: string }) {
  return (
    <div className="my-1 flex items-center gap-2">
      <div className="h-px flex-1 bg-primary/70" />
      <span className="rounded border border-primary/60 bg-primary/15 px-2 py-0.5 text-[11px] font-bold text-primary">
        ▶ ${fmt(price)} <span className={`ml-1 ${pullTone}`}>{pullArrow}</span>
      </span>
      <div className="h-px flex-1 bg-primary/70" />
    </div>
  );
}

export default StrikeMap;
