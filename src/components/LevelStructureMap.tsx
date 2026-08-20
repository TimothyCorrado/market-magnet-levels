// Compact "why this level exists" visualization.
//
// X axis = strike. Above the mid-line = Call OI, below = Put OI.
// A thin GEX ribbon under the bars shows positive (green) / negative (rose)
// net gamma per strike. The spot line and the named levels are marked.

import type { GexRow } from "@/lib/gex-engine";

export type MapMarker = {
  label: string;
  short: string;
  strike: number | null;
  tone: string; // stroke/text color class
};

export function LevelStructureMap({
  symbol,
  rows,
  spot,
  markers,
}: {
  symbol: string;
  rows: GexRow[];
  spot: number | null;
  markers: MapMarker[];
}) {
  const data = rows.slice().sort((a, b) => a.strike - b.strike);
  if (data.length < 2 || spot == null) {
    return (
      <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1 text-[10px] text-muted-foreground">
        {symbol}: not enough chain data to draw the positioning map.
      </div>
    );
  }

  const W = 1000;
  const H = 150;
  const padL = 4;
  const padR = 4;
  const mid = 74;
  const minK = data[0].strike;
  const maxK = data[data.length - 1].strike;
  const span = Math.max(maxK - minK, 1e-6);
  const x = (k: number) => padL + ((k - minK) / span) * (W - padL - padR);
  const maxOI = Math.max(...data.map((r) => Math.max(r.callOI, r.putOI)), 1);
  const maxGex = Math.max(...data.map((r) => Math.abs(r.netGEX)), 1);
  const barW = Math.max(1.5, (W - padL - padR) / data.length - 1.5);

  return (
    <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1">
      <div className="mb-0.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {symbol} positioning map — Call OI ▲ / Put OI ▼ · GEX ribbon
        </span>
        <span className="flex flex-wrap items-center gap-2 font-mono text-[9px]">
          {markers
            .filter((m) => m.strike != null)
            .map((m) => (
              <span key={m.label} className={m.tone}>
                {m.short} {m.strike!.toFixed(2)}
              </span>
            ))}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[150px] w-full" preserveAspectRatio="none">
        {/* mid line */}
        <line x1={0} y1={mid} x2={W} y2={mid} className="stroke-border" strokeWidth={1} />
        {data.map((r) => {
          const cx = x(r.strike);
          const ch = (r.callOI / maxOI) * 60;
          const ph = (r.putOI / maxOI) * 60;
          const gh = (Math.abs(r.netGEX) / maxGex) * 18;
          return (
            <g key={r.strike}>
              <rect
                x={cx - barW / 2}
                y={mid - ch}
                width={barW}
                height={ch}
                className="fill-emerald-400/60"
              >
                <title>{`${r.strike} · Call OI ${Math.round(r.callOI).toLocaleString()}`}</title>
              </rect>
              <rect
                x={cx - barW / 2}
                y={mid}
                width={barW}
                height={ph}
                className="fill-rose-400/60"
              >
                <title>{`${r.strike} · Put OI ${Math.round(r.putOI).toLocaleString()}`}</title>
              </rect>
              <rect
                x={cx - barW / 2}
                y={H - 22 - gh}
                width={barW}
                height={gh}
                className={r.netGEX >= 0 ? "fill-emerald-500/70" : "fill-rose-500/70"}
              >
                <title>{`${r.strike} · Net GEX ${Math.round(r.netGEX).toLocaleString()}`}</title>
              </rect>
            </g>
          );
        })}
        {/* spot */}
        <line
          x1={x(spot)}
          y1={0}
          x2={x(spot)}
          y2={H - 20}
          className="stroke-foreground"
          strokeWidth={1.5}
          strokeDasharray="4 3"
        />
        <text x={x(spot) + 4} y={11} className="fill-foreground text-[10px]" fontSize={10}>
          spot {spot.toFixed(2)}
        </text>
        {/* level markers */}
        {markers
          .filter((m) => m.strike != null && m.strike >= minK && m.strike <= maxK)
          .map((m, i) => (
            <g key={m.label}>
              <line
                x1={x(m.strike!)}
                y1={0}
                x2={x(m.strike!)}
                y2={H - 20}
                className={m.tone}
                stroke="currentColor"
                strokeWidth={1}
                opacity={0.75}
              />
              <text
                x={x(m.strike!) + 3}
                y={22 + (i % 4) * 11}
                className={m.tone}
                fill="currentColor"
                fontSize={9}
              >
                {m.short}
              </text>
            </g>
          ))}
        {/* axis labels */}
        <text x={2} y={H - 4} className="fill-muted-foreground" fontSize={9}>
          {minK}
        </text>
        <text x={W - 40} y={H - 4} className="fill-muted-foreground" fontSize={9}>
          {maxK}
        </text>
      </svg>
    </div>
  );
}
