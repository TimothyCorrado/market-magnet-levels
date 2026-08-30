// Expandable institutional level row.
//
// Collapsed: identical compact one-liner as before (label · badges · strike · distance).
// Expanded: WHY the level exists, the positioning behind it, how it changed,
// estimated dealer behaviour, a 0-100 strength score and the contract-level
// activity around the strike.

import { useMemo, useState } from "react";
import type { ContractRow, LevelDetail } from "@/lib/level-detail";
import { PROVENANCE_NOTE } from "@/lib/level-detail";
import type { LevelPick, GammaFlipResult } from "@/lib/level-engine";


type Filter = "all" | "calls" | "puts" | "largest" | "nearest";

function fmtInt(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  return Math.round(n).toLocaleString();
}
function fmtSigned(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  const v = Math.round(n);
  return v > 0 ? `+${v.toLocaleString()}` : v.toLocaleString();
}
function fmtCompact(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${abs.toFixed(0)}`;
}
function fmtMoney(n: number | null): string {
  if (n == null || !isFinite(n)) return "—";
  return `$${fmtCompact(n)}`;
}

const STATUS_TONE: Record<string, string> = {
  STRENGTHENING: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  WEAKENING: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  STABLE: "border-border bg-secondary text-muted-foreground",
  NEW: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  REMOVED: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  "NO DATA": "border-border bg-secondary text-muted-foreground",
};

function Tag({ p, children }: { p: keyof typeof PROVENANCE_NOTE; children: React.ReactNode }) {
  const tone =
    p === "observed"
      ? "text-emerald-300/90"
      : p === "calculated"
        ? "text-sky-300/90"
        : "text-amber-300/90";
  return (
    <span title={PROVENANCE_NOTE[p]} className={`cursor-help ${tone}`}>
      {children}
    </span>
  );
}

function Field({
  label,
  value,
  p,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  p: keyof typeof PROVENANCE_NOTE;
  tone?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border/25 px-1 py-[2px] last:border-b-0">
      <Tag p={p}>
        <span className="text-[10px] uppercase tracking-wide">{label}</span>
      </Tag>
      <span className={`font-mono text-[11px] ${tone ?? "text-foreground"}`}>{value}</span>
    </div>
  );
}

export function LevelDetailRow({
  label,
  detail,
  value,
  spot,
  method,
  mode,
  unreliableNote = null,
  pick = null,
  flip = null,
}: {
  label: string;
  detail: LevelDetail | null;
  value: number | null;
  spot: number | null;
  method?: "OI" | "GEX";
  mode?: "active" | "structural";
  /** When set, the numeric level is replaced by this caveat (unreliable level). */
  unreliableNote?: string | null;
  /** Selection math from the canonical level engine (why THIS strike won). */
  pick?: LevelPick | null;
  /** Gamma-flip curve result (for the Gamma Flip row only). */
  flip?: GammaFlipResult | null;
}) {

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const dist = value != null && spot != null ? value - spot : null;

  const contracts = useMemo<ContractRow[]>(() => {
    const rows = detail?.contracts ?? [];
    switch (filter) {
      case "calls":
        return rows.filter((r) => r.side === "CALL");
      case "puts":
        return rows.filter((r) => r.side === "PUT");
      case "largest":
        return [...rows].sort((a, b) => b.volume - a.volume);
      case "nearest":
        return [...rows].sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset));
      default:
        return rows;
    }
  }, [detail, filter]);

  return (
    <div className="border-b border-border/30 last:border-b-0">
      <button
        type="button"
        onClick={() => detail && setOpen((o) => !o)}
        disabled={!detail}
        className={`flex w-full items-center justify-between gap-2 px-1 py-0.5 text-left font-mono text-[11px] ${
          detail ? "cursor-pointer hover:bg-secondary/40" : "cursor-default"
        }`}
      >
        <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
          {detail && (
            <span className="text-[9px] text-muted-foreground/70">{open ? "▾" : "▸"}</span>
          )}
          <span className="truncate">{label}</span>
          {mode && method === "OI" && (
            <span
              className={`rounded px-1 py-[1px] text-[9px] font-semibold uppercase ${
                mode === "active" ? "bg-primary/15 text-primary" : "bg-magnet/15 text-magnet"
              }`}
            >
              {mode === "active" ? "ACT" : "STR"}
            </span>
          )}
          {method && (
            <span
              className={`rounded px-1 py-[1px] text-[9px] font-semibold uppercase ${
                method === "OI" ? "bg-primary/15 text-primary" : "bg-magnet/15 text-magnet"
              }`}
            >
              {method}
            </span>
          )}
          {detail && (
            <span
              title={`Level strength ${detail.strength}/100 — ${detail.strengthLabel}. ${detail.strengthFactors
                .map((f) => `${f.label}: ${f.points}/${f.max} (${f.detail})`)
                .join(" ")}`}
              className={`cursor-help rounded px-1 py-[1px] text-[9px] font-semibold ${
                detail.strength >= 80
                  ? "bg-emerald-500/15 text-emerald-300"
                  : detail.strength >= 60
                    ? "bg-sky-500/15 text-sky-300"
                    : detail.strength >= 35
                      ? "bg-amber-500/15 text-amber-300"
                      : "bg-secondary text-muted-foreground"
              }`}
            >
              Str {detail.strength}/100

            </span>
          )}
        </span>
        <span className="flex items-center gap-2 whitespace-nowrap">
          {unreliableNote ? (
            <span className="text-[10px] font-medium text-amber-300" title={unreliableNote}>
              {unreliableNote}
            </span>
          ) : (
          <span className="font-semibold text-foreground">
            {value != null ? value.toFixed(2) : "—"}
          </span>
          )}
          {!unreliableNote && dist != null ? (
            <span className={`text-[10px] ${dist >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
              {dist >= 0 ? "+" : ""}
              {dist.toFixed(2)}
            </span>
          ) : (
            <span className="text-[10px] text-muted-foreground">—</span>
          )}
        </span>
      </button>

      {open && detail && (
        <div className="space-y-1.5 rounded border border-border/60 bg-background/40 px-2 py-1.5">
          {/* Header: strength + change status */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-mono text-[11px] font-semibold text-foreground">
              {detail.strike?.toFixed(2)} {detail.typeLabel.toUpperCase()}
            </span>
            <div className="flex items-center gap-1.5">
              <span
                title={detail.strengthFactors
                  .map((f) => `${f.label}: ${f.points}/${f.max} — ${f.detail}`)
                  .join("\n")}
                className="cursor-help rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] font-semibold"
              >
                Strength: {detail.strength}/100 — {detail.strengthLabel}
              </span>
              <span
                title={detail.changeNote}
                className={`cursor-help rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  STATUS_TONE[detail.changeStatus]
                }`}
              >
                {detail.changeStatus}
              </span>
            </div>
          </div>


          {/* Selection math — why THIS strike won, from the canonical engine */}
          {pick && (
            <div className="space-y-0.5 rounded border border-border/60 bg-secondary/20 px-1.5 py-1 text-[10px] leading-relaxed">
              <div className="font-semibold text-foreground">Why this strike was selected</div>
              <div className="text-muted-foreground">{pick.reason}</div>
              <div className="font-mono text-muted-foreground">
                Selection score {pick.score ?? "—"} · confidence {pick.confidence ?? "—"}/100 ({pick.confidenceLabel})
                {pick.netGEX != null && (
                  <> · net GEX {pick.netGEX >= 0 ? "+" : ""}{fmtMoney(pick.netGEX).replace("$-", "-$")}</>
                )}
              </div>
              <div className="text-muted-foreground/80">Formula: {pick.formula}</div>
            </div>
          )}
          {flip && (
            <div className="space-y-0.5 rounded border border-border/60 bg-secondary/20 px-1.5 py-1 text-[10px] leading-relaxed">
              <div className="font-semibold text-foreground">Why this level was selected</div>
              <div className="font-mono text-muted-foreground">
                {flip.strike != null
                  ? `Aggregate dealer gamma crosses zero at ${flip.strike} (gamma ${fmtCompact(flip.belowGamma)} just below → ${fmtCompact(flip.aboveGamma)} just above), interpolated between the two bracketing prices.`
                  : (flip.note ?? "No reliable Gamma Flip nearby.")}
              </div>
              <div className="text-muted-foreground/80">Method: {flip.method}</div>
            </div>
          )}


          {/* Metrics */}
          <div className="grid gap-x-3 sm:grid-cols-2">
            <div>
              <Field label="Strike" p="observed" value={detail.strike?.toFixed(2) ?? "—"} />
              <Field label="Level Type" p="calculated" value={detail.typeLabel} />
              <Field
                label="Dist. from spot"
                p="calculated"
                tone={
                  (detail.distance ?? 0) >= 0 ? "text-emerald-300" : "text-rose-300"
                }
                value={
                  detail.distance == null
                    ? "—"
                    : `${detail.distance >= 0 ? "+" : ""}${detail.distance.toFixed(2)} (${detail.distancePct?.toFixed(2)}%)`
                }
              />
              <Field label="Call OI" p="observed" value={fmtInt(detail.callOI)} />
              <Field label="Put OI" p="observed" value={fmtInt(detail.putOI)} />
              <Field label="Total OI" p="observed" value={fmtInt(detail.totalOI)} />
              <Field label="Call Volume" p="observed" value={fmtInt(detail.callVol)} />
              <Field label="Put Volume" p="observed" value={fmtInt(detail.putVol)} />
            </div>
            <div>
              <Field
                label="Net GEX"
                p="calculated"
                tone={detail.netGEX >= 0 ? "text-emerald-300" : "text-rose-300"}
                value={fmtCompact(detail.netGEX)}
              />
              <Field label="Positive GEX" p="calculated" tone="text-emerald-300" value={fmtCompact(detail.positiveGEX)} />
              <Field label="Negative GEX" p="calculated" tone="text-rose-300" value={fmtCompact(detail.negativeGEX)} />
              <Field
                label="Primary Expiration"
                p="observed"
                value={`${detail.expiration}${detail.chainExpirations > 1 ? ` (of ${detail.chainExpirations})` : ""}`}
              />
              <Field
                label="OI Change"
                p="calculated"
                tone={
                  detail.deltaTotalOI == null
                    ? undefined
                    : detail.deltaTotalOI >= 0
                      ? "text-emerald-300"
                      : "text-rose-300"
                }
                value={
                  detail.deltaTotalOI == null
                    ? "no snapshot"
                    : `${fmtSigned(detail.deltaTotalOI)} (C ${fmtSigned(detail.deltaCallOI)} / P ${fmtSigned(detail.deltaPutOI)})`
                }
              />
              <Field
                label="Δ Net GEX"
                p="calculated"
                value={detail.deltaNetGEX == null ? "no snapshot" : fmtCompact(detail.deltaNetGEX)}
              />
              <Field
                label="Volume / OI"
                p="calculated"
                value={detail.volOIRatio == null ? "—" : detail.volOIRatio.toFixed(2)}
              />
              <Field
                label="SPX/SPY Confirm"
                p="calculated"
                tone={
                  detail.confirmation.status === "STRONG"
                    ? "text-emerald-300"
                    : detail.confirmation.status === "MODERATE"
                      ? "text-sky-300"
                      : detail.confirmation.status === "WEAK / DIVERGENT"
                        ? "text-amber-300"
                        : undefined
                }
                value={
                  detail.confirmation.equivalent == null
                    ? detail.confirmation.status
                    : `${detail.confirmation.status} · ${detail.confirmation.counterpartSymbol} ≈ ${detail.confirmation.equivalent.toFixed(2)}`
                }
              />
            </div>
          </div>

          {/* Why */}
          <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-primary">
              Why this level matters
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{detail.why}</p>
          </div>

          {/* Positioning change */}
          <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-foreground">
              Positioning change
            </div>
            <div className="mt-0.5 grid gap-x-3 font-mono text-[10px] sm:grid-cols-3">
              <span className="text-muted-foreground">
                OI now <span className="text-foreground">{fmtInt(detail.totalOI)}</span>
              </span>
              <span className="text-muted-foreground">
                OI prev{" "}
                <span className="text-foreground">
                  {detail.prevCallOI == null ? "—" : fmtInt((detail.prevCallOI ?? 0) + (detail.prevPutOI ?? 0))}
                </span>
              </span>
              <span className="text-muted-foreground">
                Δ OI <span className="text-foreground">{fmtSigned(detail.deltaTotalOI)}</span>
              </span>
              <span className="text-muted-foreground">
                GEX now <span className="text-foreground">{fmtCompact(detail.netGEX)}</span>
              </span>
              <span className="text-muted-foreground">
                GEX prev <span className="text-foreground">{fmtCompact(detail.prevNetGEX)}</span>
              </span>
              <span className="text-muted-foreground">
                Δ GEX <span className="text-foreground">{fmtCompact(detail.deltaNetGEX)}</span>
              </span>
            </div>
            <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{detail.changeNote}</p>
          </div>

          {/* Dealer behaviour (inferred) */}
          <div className="rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1">
            <Tag p="inferred">
              <span className="text-[10px] font-semibold uppercase tracking-wider">
                Expected dealer behaviour (inferred)
              </span>
            </Tag>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              {detail.dealerBehavior}
            </p>
          </div>

          {/* Cross-market confirmation */}
          <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-foreground">
              Cross-market confirmation
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              {detail.confirmation.explanation}
            </p>
          </div>

          {/* Options activity */}
          <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-foreground">
                Options activity behind this level
              </span>
              <div className="flex items-center gap-1 text-[10px]">
                {(
                  [
                    ["all", "All"],
                    ["calls", "Calls"],
                    ["puts", "Puts"],
                    ["largest", "Largest"],
                    ["nearest", "Nearest"],
                  ] as [Filter, string][]
                ).map(([v, l]) => (
                  <button
                    key={v}
                    onClick={() => setFilter(v)}
                    className={`rounded border px-1.5 py-0.5 transition ${
                      filter === v
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-secondary text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
            {!detail.tradeLevelDataAvailable && (
              <p className="mt-0.5 text-[10px] text-amber-300">
                Individual trade data unavailable from current data source. Showing contract-level
                volume / open interest / GEX instead.
              </p>
            )}
            <div className="mt-1 max-h-56 overflow-auto">
              <table className="w-full font-mono text-[10px]">
                <thead className="sticky top-0 bg-card text-left text-[9px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-1 py-0.5">Sym</th>
                    <th className="px-1 py-0.5">Strike</th>
                    <th className="px-1 py-0.5">C/P</th>
                    <th className="px-1 py-0.5">Exp</th>
                    <th className="px-1 py-0.5 text-right">Volume</th>
                    <th className="px-1 py-0.5 text-right">OI</th>
                    <th className="px-1 py-0.5 text-right">Vol/OI</th>
                    <th className="px-1 py-0.5 text-right">Mid</th>
                    <th className="px-1 py-0.5 text-right">Notional</th>
                    <th className="px-1 py-0.5 text-right">GEX</th>
                  </tr>
                </thead>
                <tbody>
                  {contracts.slice(0, 40).map((r, i) => (
                    <tr
                      key={`${r.strike}-${r.side}-${i}`}
                      className={`border-t border-border/30 ${
                        r.offset === 0 ? "bg-primary/5" : ""
                      }`}
                    >
                      <td className="px-1 py-0.5">{r.symbol}</td>
                      <td className="px-1 py-0.5">{r.strike}</td>
                      <td
                        className={`px-1 py-0.5 ${
                          r.side === "CALL" ? "text-emerald-300" : "text-rose-300"
                        }`}
                      >
                        {r.side}
                      </td>
                      <td className="px-1 py-0.5 text-muted-foreground">{r.expiration}</td>
                      <td className="px-1 py-0.5 text-right">{fmtInt(r.volume)}</td>
                      <td className="px-1 py-0.5 text-right">{fmtInt(r.oi)}</td>
                      <td className="px-1 py-0.5 text-right text-muted-foreground">
                        {r.volOI == null ? "—" : r.volOI.toFixed(2)}
                      </td>
                      <td className="px-1 py-0.5 text-right text-muted-foreground">
                        {r.mid == null ? "—" : r.mid.toFixed(2)}
                      </td>
                      <td className="px-1 py-0.5 text-right text-muted-foreground">
                        {fmtMoney(r.notional)}
                      </td>
                      <td
                        className={`px-1 py-0.5 text-right ${
                          r.gex >= 0 ? "text-emerald-300" : "text-rose-300"
                        }`}
                      >
                        {fmtCompact(r.gex)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-0.5 text-[9px] text-muted-foreground/80">
              Open interest, volume, strike and expiration are observed feed data. GEX and notional
              are calculated. Nothing here identifies the participant — this is options positioning,
              not confirmed institutional orders.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
