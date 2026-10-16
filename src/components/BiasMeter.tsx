// Isolated Bias Meter — reads existing canonical rows/threshold/spot only.
// Never recalculates GEX; any error is contained so the table never breaks.
import { Component, useState, type ReactNode } from "react";

type Row = { strike: number; netGEX: number };

const f = (n: number) => n.toFixed(1);
const sgn = (n: number) => `${n >= 0 ? "+" : "-"}$${f(Math.abs(n))}M`;

function Inner({ rows, thresholdM, spot, inst }: { rows: Row[]; thresholdM: number; spot: number | null; inst: string }) {
  const [manual, setManual] = useState("");
  const price = spot ?? (Number(manual) > 0 ? Number(manual) : null);

  const all = rows
    .map((r) => ({ strike: r.strike, m: r.netGEX / 1e6 }))
    .filter((r) => Number.isFinite(r.m));
  let picked = all.filter((r) => Math.abs(r.m) >= thresholdM);
  if (picked.length < 2) picked = [...all].sort((a, b) => Math.abs(b.m) - Math.abs(a.m)).slice(0, 2);
  const active = picked.sort((a, b) => a.strike - b.strike);
  const totalBull = active.filter((r) => r.m > 0).reduce((s, r) => s + r.m, 0);
  const totalBear = active.filter((r) => r.m < 0).reduce((s, r) => s + Math.abs(r.m), 0);
  const signedSum = active.reduce((s, r) => s + r.m, 0);
  const bias = signedSum > 15 ? "BULLISH" : signedSum < -15 ? "BEARISH" : "NEUTRAL";
  const bull = active.filter((r) => r.m > 0).sort((a, b) => b.m - a.m)[0] ?? null;
  const bear = active.filter((r) => r.m < 0).sort((a, b) => a.m - b.m)[0] ?? null;
  const tone = bias === "BULLISH" ? "text-emerald-400" : bias === "BEARISH" ? "text-rose-400" : "text-muted-foreground";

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
            <span className="text-emerald-400">Bulls +${f(totalBull)}M</span> vs{" "}
            <span className="text-rose-400">Bears -${f(totalBear)}M</span>
          </div>
          <div className="text-muted-foreground">
            Dominant:{" "}
            {bear ? <span className="text-rose-400">{bear.strike} {sgn(bear.m)}</span> : "—"} vs{" "}
            {bull ? <span className="text-emerald-400">{bull.strike} {sgn(bull.m)}</span> : "—"}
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
          <div className="break-words text-[10px] text-muted-foreground">
            Formula: {active.map((r) => `${r.strike}(${sgn(r.m)})`).join(" + ")} = {sgn(signedSum)}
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

export function BiasMeter(props: { rows: Row[]; thresholdM: number; spot: number | null; inst: string }) {
  return (
    <Boundary>
      <Inner {...props} />
    </Boundary>
  );
}
