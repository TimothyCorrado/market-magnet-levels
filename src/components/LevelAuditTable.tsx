// Level Calculation Audit — raw, verifiable evidence for every selected level.
//
// Shows the candidate strikes around spot with each independent score so the
// selection of Call Wall / Put Wall / Magnet / Gamma Wall can be checked by hand.

import { useState } from "react";
import type { LevelSet, GammaFlipResult } from "@/lib/level-engine";
import { FORMULAS } from "@/lib/level-engine";

function fmtCompact(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
}
const fmtScore = (n: number | null) => (n == null ? "—" : n.toFixed(3));

function Block({ symbol, set, flip }: { symbol: string; set: LevelSet | null; flip: GammaFlipResult | null }) {
  if (!set) return <div className="px-1 py-1 text-[10px] text-muted-foreground">{symbol}: insufficient data</div>;

  // Top ~10 candidates nearest spot.
  const rows = [...set.candidates]
    .sort((a, b) => Math.abs(a.distance) - Math.abs(b.distance))
    .slice(0, 10)
    .sort((a, b) => a.strike - b.strike);

  const winner = (strike: number) =>
    [
      set.callWall.strike === strike ? "CW" : null,
      set.putWall.strike === strike ? "PW" : null,
      set.magnet.strike === strike ? "MAG" : null,
      set.gammaWall.strike === strike ? "GW" : null,
    ]
      .filter(Boolean)
      .join(" ");

  return (
    <div className="space-y-1">
      <div className="text-[10px] font-semibold text-foreground">
        {symbol} · spot {set.spot.toFixed(2)} · {set.scopeLabel} · {set.rowsInScope}/{set.rowsTotal} strikes in scope
      </div>
      <div className="text-[10px] text-muted-foreground">
        Expirations included: {set.expirations.length ? set.expirations.join(", ") : "—"}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse font-mono text-[10px]">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              {["Strike", "Call OI", "Put OI", "Call GEX", "Put GEX", "Net GEX", "CW Score", "PW Score", "MAG Score", "Dist", "Selected"].map((h) => (
                <th key={h} className="px-1 py-0.5 text-right first:text-left">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const w = winner(r.strike);
              return (
                <tr key={r.strike} className={`border-b border-border/30 ${w ? "bg-primary/5" : ""}`}>
                  <td className="px-1 py-0.5 text-left text-foreground">{r.strike}</td>
                  <td className="px-1 py-0.5 text-right">{r.callOI.toLocaleString()}</td>
                  <td className="px-1 py-0.5 text-right">{r.putOI.toLocaleString()}</td>
                  <td className="px-1 py-0.5 text-right text-emerald-300/80">{fmtCompact(r.callGEX)}</td>
                  <td className="px-1 py-0.5 text-right text-rose-300/80">{fmtCompact(r.putGEX)}</td>
                  <td className={`px-1 py-0.5 text-right ${r.netGEX >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
                    {r.netGEX >= 0 ? "+" : ""}{fmtCompact(r.netGEX)}
                  </td>
                  <td className="px-1 py-0.5 text-right">{fmtScore(r.callWallScore)}</td>
                  <td className="px-1 py-0.5 text-right">{fmtScore(r.putWallScore)}</td>
                  <td className="px-1 py-0.5 text-right">{fmtScore(r.magnetScore)}</td>
                  <td className={`px-1 py-0.5 text-right ${r.distance >= 0 ? "text-emerald-300/70" : "text-rose-300/70"}`}>
                    {r.distance >= 0 ? "+" : ""}{r.distance.toFixed(2)}
                  </td>
                  <td className="px-1 py-0.5 text-right font-semibold text-primary">{w || ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="space-y-0.5 text-[10px] text-muted-foreground">
        {[set.callWall, set.putWall, set.magnet, set.gammaWall].map((p) => (
          <div key={p.kind}>
            <span className="text-foreground">{p.kind}</span>: {p.strike ?? "—"} · score {p.score ?? "—"} ·
            confidence {p.confidence ?? "—"}/100 ({p.confidenceLabel}) — {p.reason}
          </div>
        ))}
        <div>
          <span className="text-foreground">gammaFlip</span>:{" "}
          {flip?.strike != null
            ? `${flip.strike} · aggregate gamma below = ${fmtCompact(flip.belowGamma)}, above = ${fmtCompact(flip.aboveGamma)} · method: ${flip.method}`
            : (flip?.note ?? "No reliable Gamma Flip nearby")}
        </div>
      </div>
    </div>
  );
}

export function LevelAuditTable({
  spx,
  spy,
  spxFlip,
  spyFlip,
}: {
  spx: LevelSet | null;
  spy: LevelSet | null;
  spxFlip: GammaFlipResult | null;
  spyFlip: GammaFlipResult | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-border bg-card/40">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-2 py-1 text-left text-[11px] font-semibold text-muted-foreground hover:text-foreground"
      >
        <span>Level Calculation Audit</span>
        <span>{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-border px-2 py-2">
          <Block symbol="SPX" set={spx} flip={spxFlip} />
          <Block symbol="SPY" set={spy} flip={spyFlip} />
          <div className="space-y-0.5 border-t border-border/50 pt-1.5 text-[10px] leading-relaxed text-muted-foreground">
            <div><span className="text-foreground">Call Wall — </span>{FORMULAS.callWall}</div>
            <div><span className="text-foreground">Put Wall — </span>{FORMULAS.putWall}</div>
            <div><span className="text-foreground">Magnet — </span>{FORMULAS.magnet}</div>
            <div><span className="text-foreground">Gamma Wall — </span>{FORMULAS.gammaWall}</div>
            <div><span className="text-foreground">Gamma Flip — </span>{FORMULAS.gammaFlip}</div>
            <div>
              SPX and SPY are computed from separate chains and never mixed. Strikes are deduplicated when the chain is
              built, the ×100 contract multiplier is applied exactly once, and both this section and the Institutional
              Position Summary read the same canonical strike-level GEX table.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
