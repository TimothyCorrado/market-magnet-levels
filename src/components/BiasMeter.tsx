// Isolated Bias Meter — reads existing canonical rows/threshold/spot only.
// Never recalculates GEX; any error is contained so the table never breaks.
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { buildBiasMap, gravityAlignment } from "@/lib/bias-map";

type Row = { strike: number; netGEX: number };

const f = (n: number) => n.toFixed(1);
const sgn = (n: number) => `${n >= 0 ? "+" : "-"}$${f(Math.abs(n))}M`;

function Inner({ rows, thresholdM, spot, inst, vwap = null }: { rows: Row[]; thresholdM: number; spot: number | null; inst: string; vwap?: number | null }) {
  const [manual, setManual] = useState("");
  const price = spot ?? (Number(manual) > 0 ? Number(manual) : null);

  const all = rows
    .map((r) => ({ strike: r.strike, m: r.netGEX / 1e6 }))
    .filter((r) => Number.isFinite(r.m) && Number.isFinite(r.strike));
  let picked = all.filter((r) => Math.abs(r.m) >= thresholdM);
  if (picked.length < 2) picked = [...all].sort((a, b) => Math.abs(b.m) - Math.abs(a.m)).slice(0, 2);
  const active = picked.sort((a, b) => a.strike - b.strike);
  const totalBull = active.filter((r) => r.m > 0).reduce((s, r) => s + r.m, 0);
  const totalBear = active.filter((r) => r.m < 0).reduce((s, r) => s + Math.abs(r.m), 0);
  const signedSum = active.reduce((s, r) => s + r.m, 0);
  const bias = signedSum > 15 ? "BULLISH" : signedSum < -15 ? "BEARISH" : "NEUTRAL";
  const bull = active.filter((r) => r.m > 0).sort((a, b) => b.m - a.m)[0] ?? null;
  const bear = active.filter((r) => r.m < 0).sort((a, b) => a.m - b.m)[0] ?? null;
  const hiddenBull = totalBull === 0 ? all.filter((r) => r.m > 0 && r.m < thresholdM).sort((a, b) => b.m - a.m)[0] : null;
  const tone = bias === "BULLISH" ? "text-bull" : bias === "BEARISH" ? "text-bear" : "text-muted-foreground";

  let flip: number | null = null;
  let flipText = "";
  if (bear && price != null) {
    if (price < bear.strike) {
      flip = bear.strike + 0.3;
      flipText = `Reclaim ${bear.strike} (-$${f(Math.abs(bear.m))}M) => dealers flip SELL to BUY, bullish to ${bull?.strike ?? "upside"}`;
    } else {
      flip = bear.strike - 0.3;
      flipText = `Break below ${bear.strike} (-$${f(Math.abs(bear.m))}M) accelerates dealer selling`;
    }
  }

  // 5-minute rolling price memory (in-browser only; empty after refresh).
  const hist = useRef<{ t: number; p: number }[]>([]);
  useEffect(() => {
    if (price == null) return;
    const now = Date.now();
    hist.current = [...hist.current.filter((h) => now - h.t <= 5 * 60_000), { t: now, p: price }];
  }, [price]);

  // Bias stays threshold-based; navigation and gravity read every supplied table level.
  const map = price != null ? buildBiasMap(all, active, price) : null;
  const above = price != null ? active.filter((r) => r.strike > price) : [];
  const downPath = map?.below.slice(0, 3) ?? [];
  const resist = above[0] ?? null;
  const upTarget = above.slice(1).sort((a, b) => b.m - a.m)[0] ?? null;
  const failed =
    bear != null &&
    price != null &&
    signedSum < 0 &&
    price < bear.strike &&
    hist.current.some((h) => h.p >= bear.strike);

  const gross = totalBull + totalBear;
  const bearPct = gross > 0 ? Math.round((totalBear / gross) * 100) : 50;
  const up = price != null ? [...all].filter((r) => r.strike > price).sort((a, b) => a.strike - b.strike)[0] ?? null : null;
  const dn = price != null ? [...all].filter((r) => r.strike <= price).sort((a, b) => b.strike - a.strike)[0] ?? null : null;
  const maxFlank = Math.max(Math.abs(up?.m ?? 0), Math.abs(dn?.m ?? 0), 1e-9);
  const col = (m: number) => (m < 0 ? "text-bear" : m > 0 ? "text-bull" : "text-muted-foreground");
  const chip = (r: { strike: number; m: number }) => (
    <span key={r.strike} className={`rounded border border-border px-1.5 py-0.5 tabular-nums ${col(r.m)}`}>
      {r.strike} {sgn(r.m)}
    </span>
  );
  const Tip = ({ t }: { t: string }) => (
    <span title={t} className="cursor-help rounded-full border border-border px-1 text-[9px] text-muted-foreground">?</span>
  );
  const Rung = ({ r }: { r: { strike: number; m: number } }) => (
    <div className="flex items-center gap-2">
      <span className={`w-24 tabular-nums ${col(r.m)}`}>{r.strike} {sgn(r.m)}</span>
      <div className={`rounded ${r.m < 0 ? "bg-bear" : "bg-bull"}`} style={{ height: Math.max(2, Math.round((Math.abs(r.m) / maxFlank) * 6)), width: 64 }} />
    </div>
  );
  const align = map?.gravityPrice != null && spot != null ? gravityAlignment(spot, map.gravityPrice, vwap) : "unavailable";

  return (
    <div id="bias-meter" className="space-y-2 rounded border border-border px-2 py-2 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Bias Meter</span>
        {spot != null ? (
          <span className="font-semibold tabular-nums">{inst} ${spot.toFixed(2)}</span>
        ) : (
          <label className="flex items-center gap-1 text-muted-foreground">
            {inst}: $
            <input type="number" value={manual} onChange={(e) => setManual(e.target.value)} className="w-20 rounded border border-border bg-background px-1 py-0.5 text-foreground" />
          </label>
        )}
      </div>
      {!active.length ? (
        <p className="text-muted-foreground">Awaiting qualifying strikes</p>
      ) : (
        <div id="bias-meter-isolated" className="space-y-2">
          {/* Header bias bar */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className={`font-bold ${tone}`}>{bias} {sgn(signedSum)}</span>
              <Tip t={`Active: ${active.map((r) => `${r.strike}(${sgn(r.m)})`).join(" + ")} = ${sgn(signedSum)}`} />
            </div>
            <div className="flex h-2 overflow-hidden rounded bg-muted">
              <div className="bg-bear" style={{ width: `${bearPct}%` }} />
              <div className="bg-bull" style={{ width: `${100 - bearPct}%` }} />
            </div>
            <div className="mt-0.5 flex justify-between text-[10px] tabular-nums">
              <span className="text-bear">{bearPct}% Bear -${f(totalBear)}M</span>
              <span className="text-bull">Bull +${f(totalBull)}M {100 - bearPct}%</span>
            </div>
            {hiddenBull && <div className="text-[10px] text-muted-foreground">Fading: {hiddenBull.strike} {sgn(hiddenBull.m)} below threshold</div>}
          </div>

          {/* Row 1 key levels */}
          <div className="flex flex-wrap items-center gap-2">
            {bear && <span>● DOMINANT <span className="text-bear">{bear.strike} {sgn(bear.m)}</span></span>}
            {flip != null && <span>| FLIP → <span className="font-semibold">{flip.toFixed(2)}</span> {price != null && bear && price < bear.strike ? "▲" : "▼"}</span>}
            {flipText && <Tip t={flipText} />}
          </div>

          {price != null && (
            <>
              {failed && bear && <div className="font-semibold text-bear">⚠️ Failed reclaim {bear.strike} — trap</div>}

              {/* Row 2 ladder */}
              <div className="rounded border border-border px-2 py-1">
                {up && <Rung r={up} />}
                <div className="my-0.5 font-semibold">● YOU {price.toFixed(2)}</div>
                {dn && <Rung r={dn} />}
                {map?.betweenNegatives && (
                  <div className="mt-1 flex items-center gap-1 text-bear">
                    ⚠️ High vol zone, no pin <Tip t={`Stronger wall: ${map.flankDirection}. Heuristic only.`} />
                  </div>
                )}
              </div>

              {/* Row 3 path */}
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-bear">▼ PATH</span>
                {downPath.length ? downPath.map((r, i) => <span key={r.strike} className="flex items-center gap-1">{i > 0 && "→"}{chip(r)}</span>) : <span className="text-muted-foreground">—</span>}
              </div>

              {/* Row 4 bounce + resistance */}
              <div className="flex flex-wrap items-center gap-2">
                <span>🎯 BOUNCE {map?.primary ? <span className="font-semibold">{map.primary.strike}{map.next[0] && ` / ${map.next[0].strike}`}</span> : <span className="text-muted-foreground">none</span>}</span>
                {map?.primary && <Tip t={map.reason === "positive" ? "Positive GEX cushion" : ">30% bear GEX drop — possible exhaustion"} />}
                <span>| ▲ NEXT R {resist ? <span className={col(resist.m)}>{resist.strike}{upTarget && ` → ${upTarget.strike}`}</span> : <span className="text-muted-foreground">—</span>}</span>
              </div>
            </>
          )}

          {/* Row 5 gravity */}
          <div className="border-t border-border pt-2">
            {spot != null && map?.gravityPrice != null ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1">
                  <span>Gravity</span>
                  <span className="font-semibold tabular-nums">{map.gravityPrice.toFixed(2)}</span>
                  <span className={map.gravityPrice > spot ? "text-bull" : map.gravityPrice < spot ? "text-bear" : ""}>{map.gravityPrice > spot ? "↑" : map.gravityPrice < spot ? "↓" : "•"}</span>
                  <span className={`text-[10px] ${col(map.totalPull)}`}>({map.totalPull >= 0 ? "+" : ""}{f(map.totalPull)} pull)</span>
                  <Tip t="Weighted center of all levels: GEX ÷ (distance + 0.5). Heuristic, not a forecast." />
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {map.topPulls.map((r) => (
                    <span key={r.strike} className={`rounded border border-border px-1.5 py-0.5 tabular-nums ${col(r.pull)}`}>{r.strike} {r.pull >= 0 ? "+" : ""}{f(r.pull)}</span>
                  ))}
                  <span className="text-[10px] text-muted-foreground">VWAP {align === "unavailable" ? "—" : align === "opposed" ? "⇄ chop" : "✓ aligned"}</span>
                </div>
              </div>
            ) : <div className="text-muted-foreground">{spot == null ? "Awaiting live price" : "No gravity data"}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { err: boolean }> {
  state = { err: false };
  static getDerivedStateFromError() {
    return { err: true };
  }
  render() {
    return this.state.err ? (
      <div id="bias-meter" className="text-[11px] text-muted-foreground">Bias meter unavailable</div>
    ) : (
      this.props.children
    );
  }
}

export function BiasMeter(props: { rows: Row[]; thresholdM: number; spot: number | null; inst: string; vwap?: number | null }) {
  return (
    <Boundary>
      <Inner {...props} />
    </Boundary>
  );
}
