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

  return (
    <div id="bias-meter" className="space-y-1 rounded border border-border px-2 py-2 text-[11px]">
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <span className="text-[10px] font-semibold uppercase tracking-wider">Bias Meter</span>
        {spot != null ? (
          <span>
            {inst}: <span className="text-foreground">${spot.toFixed(2)}</span>
          </span>
        ) : (
          <label className="flex items-center gap-1">
            {inst}: $
            <input
              type="number"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              className="w-20 rounded border border-border bg-background px-1 py-0.5 text-foreground"
            />
          </label>
        )}
      </div>
      {!active.length ? (
        <p className="text-muted-foreground">Awaiting threshold qualifying strikes</p>
      ) : (
        <>
          <div className={`font-semibold ${tone}`}>
            BIAS: {bias} {sgn(signedSum)} NET
          </div>
          <div>
            <span className="text-bull">Bulls +${f(totalBull)}M{hiddenBull && " active"}</span> vs{" "}
            <span className="text-bear">Bears -${f(totalBear)}M</span>
            {hiddenBull && <div className="text-muted-foreground">({hiddenBull.strike} {sgn(hiddenBull.m)} below ${thresholdM}M threshold — below-threshold positive level)</div>}
          </div>
          <div className="text-muted-foreground">
            Dominant:{" "}
            {bear ? <span className="text-bear">{bear.strike} {sgn(bear.m)}</span> : "—"} vs{" "}
            {bull ? <span className="text-bull">{bull.strike} {sgn(bull.m)}</span> : "—"}
          </div>
          <div>
            FLIP:{" "}
            {flip != null ? (
              <>
                <span className="font-semibold text-foreground">{flip.toFixed(2)}</span> — {flipText}
              </>
            ) : (
              <span className="text-muted-foreground">{bear ? "Awaiting price" : "No negative active strike"}</span>
            )}
          </div>
          {price != null && (
            <div className="mt-2 space-y-1 border-t border-border pt-2">
              {map?.betweenNegatives && map.upper && map.lower && (
                <div className="space-y-1">
                  <div className="font-semibold text-bear">BETWEEN NEGATIVES: High volatility zone. No pin favored.</div>
                  <div>Upper {map.upper.strike} ({sgn(map.upper.m)}) — potential resistance</div>
                  <div>Lower {map.lower.strike} ({sgn(map.lower.m)}) — fragile support candidate</div>
                  <div className="text-muted-foreground">
                    Stronger wall: {map.flankDirection === "down" ? `upper — bearish lean toward ${map.lower.strike}` : map.flankDirection === "up" ? `lower — upside lean toward ${map.upper.strike}` : "balanced"} (heuristic)
                  </div>
                  <div className="break-words text-[10px] text-muted-foreground">Price {price.toFixed(2)} between {map.lower.strike} and {map.upper.strike} ⇒ net flank {sgn(map.lower.m + map.upper.m)}</div>
                </div>
              )}
              {failed && bear && (
                <div className="font-semibold text-bear">
                  FAILED RECLAIM of {bear.strike} — bull trap
                  {downPath.length ? `, breakdown to ${downPath.map((r) => r.strike).join(" → ")}` : ""}
                </div>
              )}
              <div>
                DOWN MAP:{" "}
                {downPath.length ? (
                  <>
                    {downPath.map((r, i) => (
                      <span key={r.strike} className={r.m < 0 ? "text-bear" : "text-bull"}>
                        {i > 0 && " → "}{r.strike} ({sgn(r.m)})
                      </span>
                    ))}
                  </>
                ) : (
                  <span className="text-muted-foreground">No lower strikes supplied</span>
                )}
              </div>
              {map?.primary ? (
                <div>
                  BOUNCE CANDIDATES: <span className="font-semibold text-foreground">{map.primary.strike} primary{map.next[0] && `, ${map.next[0].strike} secondary`}</span>{" "}
                  <span className="text-muted-foreground">
                    {map.reason === "positive" ? "(positive GEX cushion)" : "(>30% bear GEX drop — possible exhaustion)"}
                  </span>
                </div>
              ) : <div className="text-muted-foreground">BOUNCE: No qualifying cushion or &gt;30% drop; negative levels alone do not confirm a bounce.</div>}
              <div>
                RESISTANCE:{" "}
                {resist ? (
                  <>
                    <span className={resist.m < 0 ? "text-bear" : "text-bull"}>
                      {resist.strike} ({sgn(resist.m)})
                    </span>
                    {upTarget && <> → target {upTarget.strike} ({sgn(upTarget.m)})</>}
                    <span className="text-muted-foreground">
                      {" "}
                      — {signedSum < 0 ? `reclaim likely fails while Bears -$${f(totalBear)}M > Bulls +$${f(totalBull)}M` : "Bulls dominate, reclaim favored"}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">No significant strikes above</span>
                )}
              </div>
              {map?.breakLevel && (
                <div className="text-muted-foreground">
                  If break below {map.breakLevel.strike} ⇒ {map.next.length ? `next potential magnet ${map.next.map((r) => `${r.strike} (${sgn(r.m)})`).join(" → then ")}` : "no lower strikes supplied — next target unavailable"}
                </div>
              )}
            </div>
          )}
          <div className="break-words text-[10px] text-muted-foreground">
            Formula: {active.map((r) => `${r.strike}(${sgn(r.m)})`).join(" + ")} = {sgn(signedSum)}
          </div>
          <div id="bias-meter-isolated" className="mt-2 space-y-1 border-t border-border pt-2 break-words">
            <div className="font-semibold">TRUE GRAVITY (all levels)</div>
            {spot != null && map?.gravityPrice != null ? (
              <>
                <div className={map.totalPull < 0 ? "text-bear" : map.totalPull > 0 ? "text-bull" : "text-muted-foreground"}>
                  {map.totalPull > 0 ? "BULL" : map.totalPull < 0 ? "BEAR" : "NEUTRAL"} {map.totalPull >= 0 ? "+" : ""}{f(map.totalPull)} pull → center {map.gravityPrice.toFixed(2)} ({map.gravityPrice > spot ? "above price" : map.gravityPrice < spot ? "below price" : "at price"})
                </div>
                <div className="text-muted-foreground">
                  VWAP vs GRAVITY: {gravityAlignment(spot, map.gravityPrice, vwap) === "unavailable" ? "VWAP unavailable — alignment unavailable" : `VWAP ${vwap?.toFixed(2)} vs Gravity ${map.gravityPrice.toFixed(2)} — ${gravityAlignment(spot, map.gravityPrice, vwap) === "opposed" ? "TRAPPED — chop candidate" : gravityAlignment(spot, map.gravityPrice, vwap)}`}
                </div>
                <div>Top 3 pulls: {map.topPulls.map((r) => `${r.strike} ${r.pull >= 0 ? "+" : ""}${f(r.pull)} pull (${f(r.distance)}pt away)`).join(" · ")}</div>
                <div className="text-[10px] text-muted-foreground">Heuristic weighted center, not a price forecast or confirmed dealer flow. Negative GEX can accelerate moves in either direction.</div>
              </>
            ) : <div className="text-muted-foreground">{spot == null ? "Awaiting live price" : "No nonzero GEX available for gravity"}</div>}
          </div>
        </>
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
