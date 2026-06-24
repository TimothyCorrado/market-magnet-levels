// SPX Institutional Gamma Matrix
// -------------------------------
// Dedicated multi-expiration GEX matrix for SPX on its NATIVE scale.
// Mirrors GammaMatrix.tsx in structure but never falls back to Yahoo —
// only CBOE delayed quotes or a user-uploaded CSV. Exposes the underlying
// data (call/put OI + γ) behind every wall/flip the dashboard reports.
//
// Highlights inside the matrix:
//   GW  = Gamma Wall · CW = Call Wall · PW = Put Wall · Flip = Gamma Flip
//   +PK = Largest Positive GEX · −PK = Largest Negative GEX
//
// Click a strike to reveal the full per-expiration calculation breakdown.

import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import type { OptionsData } from "@/lib/options.functions";
import { fetchCboeSpxChain } from "@/lib/cboe.functions";
import {
  computeGEX,
  formatGEX,
  gexCellColor,
  type GexRow,
  type GexStructure,
} from "@/lib/gex-engine";
import type { SpxStatus } from "@/components/SpxStatusPanel";

type Props = {
  spxChain: OptionsData | null;
  spxPrice: number | null;
  ratio: number | null;
  spxStatus?: SpxStatus;
  /** SPY GEX on native SPY scale, for confluence column in compare mode. */
  spyStructure?: GexStructure | null;
  maxExpirations?: number;
  windowSize?: number;
};

type CellValue = { net: number; callGEX: number; putGEX: number; row: GexRow | null };
type Row = { strike: number; byExp: Record<string, CellValue>; totalAbs: number; netTotal: number };

const HIGHLIGHTS = {
  gammaWall: { label: "GW",   tone: "border-violet-400/60 bg-violet-500/25 text-violet-100",   title: "SPX Gamma Wall" },
  callWall:  { label: "CW",   tone: "border-rose-400/60 bg-rose-500/25 text-rose-100",         title: "SPX Call Wall" },
  putWall:   { label: "PW",   tone: "border-emerald-400/60 bg-emerald-500/25 text-emerald-100", title: "SPX Put Wall" },
  flip:      { label: "Flip", tone: "border-sky-400/60 bg-sky-500/25 text-sky-100",            title: "SPX Gamma Flip" },
  topPos:    { label: "+PK",  tone: "border-emerald-300/60 bg-emerald-400/15 text-emerald-200", title: "Largest Positive GEX" },
  topNeg:    { label: "−PK",  tone: "border-rose-300/60 bg-rose-400/15 text-rose-200",          title: "Largest Negative GEX" },
} as const;

function relAge(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m ago`;
}

export function SpxGammaMatrix({
  spxChain,
  spxPrice,
  ratio,
  spxStatus,
  spyStructure,
  maxExpirations = 5,
  windowSize = 30,
}: Props) {
  const fetchCboe = useServerFn(fetchCboeSpxChain);
  const [windowN, setWindowN] = useState(windowSize);
  const [showCalc, setShowCalc] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [compareSpy, setCompareSpy] = useState(false);

  // ── Empty / unavailable state ───────────────────────────────────────────
  if (!spxChain || !spxPrice) {
    return (
      <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
        <header className="mb-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
            SPX Institutional Gamma Matrix
          </h2>
          <p className="text-[10px] text-muted-foreground">
            Raw SPX positioning · CBOE Delayed / CSV Upload · no synthetic data
          </p>
        </header>
        <div className="rounded-md border border-rose-500/40 bg-rose-500/10 p-4 text-center text-xs text-rose-200">
          SPX Institutional Data Unavailable.
          <div className="mt-1 text-[10px] text-rose-200/70">
            Connect CBOE or upload an SPX options chain CSV via the SPX Status panel above.
          </div>
        </div>
      </section>
    );
  }

  const source = spxStatus?.source ?? (spxChain.oiSource === "cboe" ? "CBOE" : spxChain.oiSource === "csv" ? "CSV Upload" : "Unavailable");
  const isCboe = source === "CBOE";
  const price = spxPrice;

  // ── Expirations to load ─────────────────────────────────────────────────
  const targets = useMemo(() => {
    const list = spxChain.expirations ?? [];
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = list.filter((e) => e.date >= today).slice(0, maxExpirations);
    if (!upcoming.find((e) => e.date === spxChain.expiration)) {
      upcoming.unshift({ date: spxChain.expiration, unix: 0 });
    }
    return upcoming.slice(0, maxExpirations);
  }, [spxChain.expirations, spxChain.expiration, maxExpirations]);

  // CBOE: fetch each expiration (server-side raw payload is cached).
  // CSV: only the single uploaded expiration is available.
  const query = useQuery({
    queryKey: ["spxGammaMatrix", source, spxChain.expiration, targets.map((t) => t.date).join(",")],
    queryFn: async () => {
      const out: { expiration: string; gex: GexStructure }[] = [];
      for (const t of targets) {
        try {
          const d =
            t.date === spxChain.expiration
              ? spxChain
              : isCboe
                ? await fetchCboe({ data: { expiration: t.date } })
                : null;
          if (!d) continue;
          out.push({ expiration: d.expiration, gex: computeGEX(d, price) });
        } catch {
          /* skip */
        }
      }
      return out;
    },
    staleTime: 60_000,
  });

  const expirations = useMemo(
    () => (query.data ?? []).map((e) => e.expiration),
    [query.data],
  );

  // ── Build matrix ────────────────────────────────────────────────────────
  const rows: Row[] = useMemo(() => {
    const sets = query.data ?? [];
    if (!sets.length) return [];
    const all = new Set<number>();
    for (const s of sets) for (const r of s.gex.rows) all.add(r.strike);
    const list: Row[] = [];
    for (const strike of all) {
      const byExp: Record<string, CellValue> = {};
      let totalAbs = 0;
      let netTotal = 0;
      for (const s of sets) {
        const row = s.gex.rows.find((r) => r.strike === strike) ?? null;
        const callGEX = row?.callGEX ?? 0;
        const putGEX = row?.putGEX ?? 0;
        const net = callGEX + putGEX;
        byExp[s.expiration] = { net, callGEX, putGEX, row };
        totalAbs += Math.abs(net);
        netTotal += net;
      }
      list.push({ strike, byExp, totalAbs, netTotal });
    }
    return list;
  }, [query.data]);

  // ── Native SPX levels (from nearest expiration's GEX structure) ────────
  const nearest = query.data?.[0]?.gex ?? null;
  const levelsByStrike = useMemo(() => {
    const m = new Map<number, string[]>();
    const push = (strike: number | null, key: keyof typeof HIGHLIGHTS) => {
      if (strike == null) return;
      const arr = m.get(strike) ?? [];
      arr.push(key);
      m.set(strike, arr);
    };
    if (nearest) {
      push(nearest.gammaWall, "gammaWall");
      push(nearest.callWall,  "callWall");
      push(nearest.putWall,   "putWall");
      push(nearest.gammaFlip, "flip");
      push(nearest.topPosStrike, "topPos");
      push(nearest.topNegStrike, "topNeg");
    }
    return m;
  }, [nearest]);

  // ── Window + sort (strike desc) ────────────────────────────────────────
  const windowed = useMemo(() => {
    const above = rows.filter((r) => r.strike > price).sort((a, b) => a.strike - b.strike).slice(0, windowN);
    const below = rows.filter((r) => r.strike < price).sort((a, b) => b.strike - a.strike).slice(0, windowN);
    const at = rows.filter((r) => r.strike === price);
    return [...below, ...at, ...above].sort((a, b) => b.strike - a.strike);
  }, [rows, price, windowN]);

  const scale = useMemo(() => {
    let m = 0;
    for (const r of windowed) for (const e of expirations) {
      const v = Math.abs(r.byExp[e]?.net ?? 0);
      if (v > m) m = v;
    }
    return m || 1;
  }, [windowed, expirations]);

  // ── Summary per expiration ─────────────────────────────────────────────
  const summary = useMemo(() => {
    return expirations.map((e) => {
      let total = 0;
      let strongest: { strike: number; net: number } | null = null;
      let topPos: { strike: number; net: number } | null = null;
      let topNeg: { strike: number; net: number } | null = null;
      for (const r of rows) {
        const c = r.byExp[e];
        if (!c) continue;
        total += c.net;
        if (!strongest || Math.abs(c.net) > Math.abs(strongest.net))
          strongest = { strike: r.strike, net: c.net };
        if (!topPos || c.net > topPos.net) topPos = { strike: r.strike, net: c.net };
        if (!topNeg || c.net < topNeg.net) topNeg = { strike: r.strike, net: c.net };
      }
      return { exp: e, total, strongest, topPos, topNeg };
    });
  }, [rows, expirations]);

  const selectedRow = selected != null ? rows.find((r) => r.strike === selected) ?? null : null;

  // ── Confluence column (compare mode) ───────────────────────────────────
  const confluenceFor = (spxStrike: number): { spyEq: number | null; spyNearest: number | null; score: "HIGH" | "MED" | "LOW" | "—" } => {
    if (!compareSpy || !ratio) return { spyEq: null, spyNearest: null, score: "—" };
    const spyEq = +(spxStrike / ratio).toFixed(2);
    const spyRows = spyStructure?.rows ?? [];
    if (!spyRows.length) return { spyEq, spyNearest: null, score: "—" };
    const nearest = spyRows.reduce((b, r) =>
      Math.abs(r.strike - spyEq) < Math.abs(b.strike - spyEq) ? r : b,
    );
    const d = Math.abs(nearest.strike - spyEq);
    const score = d <= 0.5 ? "HIGH" : d <= 1.0 ? "MED" : "LOW";
    return { spyEq, spyNearest: nearest.strike, score };
  };

  return (
    <section className="rounded-xl border border-violet-500/40 bg-card p-4 shadow-sm">
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-violet-200">
            SPX Institutional Gamma Matrix
          </h2>
          <p className="text-[10px] text-muted-foreground">
            Raw SPX positioning · γ × OI × 100 × spot · no synthetic data
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="rounded border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 font-mono text-violet-200">
            Source: {source === "CBOE" ? "CBOE Delayed Quotes" : source}
          </span>
          <span className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-muted-foreground">
            Greeks: {nearest ? nearest.quality.overall.replace(" Gamma", "") : "—"}
          </span>
          <span className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-muted-foreground">
            Updated: {relAge(spxStatus?.timestamp ?? null)}
          </span>
        </div>
      </div>

      {/* Controls */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-muted-foreground">Window:</span>
        {[15, 30, 50].map((n) => (
          <button
            key={n}
            onClick={() => setWindowN(n)}
            className={`rounded-md border px-2 py-0.5 transition ${
              windowN === n
                ? "border-primary bg-primary/15 text-primary"
                : "border-border bg-secondary text-muted-foreground hover:text-foreground"
            }`}
          >
            ±{n}
          </button>
        ))}
        <button
          onClick={() => setWindowN(999)}
          className={`rounded-md border px-2 py-0.5 transition ${
            windowN === 999
              ? "border-primary bg-primary/15 text-primary"
              : "border-border bg-secondary text-muted-foreground hover:text-foreground"
          }`}
        >
          Full
        </button>
        <span className="text-muted-foreground">·</span>
        <button
          onClick={() => setShowCalc((v) => !v)}
          className={`rounded-md border px-2 py-0.5 transition ${
            showCalc
              ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
              : "border-border bg-secondary text-muted-foreground hover:text-foreground"
          }`}
          title="Click any strike to see the full call/put OI · γ · GEX breakdown"
        >
          Show Calculation
        </button>
        {spyStructure && ratio && (
          <button
            onClick={() => setCompareSpy((v) => !v)}
            className={`rounded-md border px-2 py-0.5 transition ${
              compareSpy
                ? "border-sky-400/60 bg-sky-500/15 text-sky-200"
                : "border-border bg-secondary text-muted-foreground hover:text-foreground"
            }`}
            title="Add SPX→SPY equivalent and nearest SPY strike columns"
          >
            Compare to SPY
          </button>
        )}
        <span className="ml-auto font-mono text-[10px] text-muted-foreground">
          SPX Spot: <span className="text-foreground">{price.toFixed(2)}</span>
          {ratio ? <> · Ratio: <span className="text-foreground">{ratio.toFixed(4)}</span></> : null}
        </span>
      </div>

      {query.isLoading && (
        <div className="py-8 text-center text-xs text-muted-foreground">Loading SPX expirations…</div>
      )}

      {!query.isLoading && expirations.length === 0 && (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-center text-xs text-rose-200">
          SPX Institutional Data Unavailable.
        </div>
      )}

      {!query.isLoading && expirations.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] font-mono">
            <thead>
              <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="sticky left-0 z-10 bg-card py-1.5 pr-3 text-right">Strike</th>
                {expirations.map((e, i) => (
                  <th key={e} className="px-1.5 py-1.5 text-center">
                    {i === 0 ? "0DTE" : e.slice(5)}
                  </th>
                ))}
                <th className="px-1.5 py-1.5 text-center text-muted-foreground/80">Net</th>
                {compareSpy && <th className="px-1.5 py-1.5 text-center">SPX→SPY</th>}
                {compareSpy && <th className="px-1.5 py-1.5 text-center">SPY Nearest</th>}
                {compareSpy && <th className="px-1.5 py-1.5 text-center">Conf</th>}
              </tr>
            </thead>
            <tbody>
              {windowed.map((r) => {
                const isSpot = Math.abs(r.strike - price) <= 2.51;
                const tags = (levelsByStrike.get(r.strike) ?? []).map((k) => HIGHLIGHTS[k as keyof typeof HIGHLIGHTS]);
                const isSel = selected === r.strike;
                const conf = confluenceFor(r.strike);
                return (
                  <Fragment key={r.strike}>
                    <tr
                      key={r.strike}
                      onClick={() => setSelected(isSel ? null : r.strike)}
                      className={`cursor-pointer transition ${
                        isSpot ? "ring-1 ring-primary/40" : ""
                      } ${isSel ? "bg-amber-500/10" : "hover:bg-secondary/40"}`}
                    >
                      <td
                        className={`sticky left-0 z-10 bg-card py-1 pr-3 text-right ${
                          isSpot ? "text-primary font-bold" : "text-foreground"
                        } ${isSel ? "bg-amber-500/10" : ""}`}
                      >
                        <span className="inline-flex items-center gap-1">
                          {tags.map((t) => (
                            <span
                              key={t.label}
                              className={`rounded border px-1 text-[8px] font-semibold uppercase tracking-wider ${t.tone}`}
                              title={t.title}
                            >
                              {t.label}
                            </span>
                          ))}
                          <span>{r.strike}</span>
                          {isSpot && <span className="text-[9px] uppercase">spot</span>}
                        </span>
                      </td>
                      {expirations.map((e) => {
                        const c = r.byExp[e];
                        const net = c?.net ?? 0;
                        const style = gexCellColor(net / scale);
                        return (
                          <td
                            key={e}
                            className="px-1 py-1 text-center"
                            title={`${e} · call GEX ${formatGEX(c?.callGEX ?? 0)} / put GEX ${formatGEX(c?.putGEX ?? 0)}`}
                          >
                            <span
                              className="inline-block min-w-[56px] rounded px-1.5 py-0.5 text-[10px]"
                              style={{ background: style.bg, color: style.fg }}
                            >
                              {net === 0 ? "·" : formatGEX(net)}
                            </span>
                          </td>
                        );
                      })}
                      <td
                        className={`px-1 py-1 text-center text-[10px] ${
                          r.netTotal > 0
                            ? "text-emerald-300"
                            : r.netTotal < 0
                              ? "text-rose-300"
                              : "text-muted-foreground"
                        }`}
                      >
                        {formatGEX(r.netTotal)}
                      </td>
                      {compareSpy && (
                        <td className="px-1 py-1 text-center text-muted-foreground">
                          {conf.spyEq != null ? conf.spyEq.toFixed(2) : "—"}
                        </td>
                      )}
                      {compareSpy && (
                        <td className="px-1 py-1 text-center text-muted-foreground">
                          {conf.spyNearest != null ? conf.spyNearest : "—"}
                        </td>
                      )}
                      {compareSpy && (
                        <td className="px-1 py-1 text-center text-[10px]">
                          <span
                            className={`rounded border px-1.5 py-0.5 ${
                              conf.score === "HIGH"
                                ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200"
                                : conf.score === "MED"
                                  ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
                                  : conf.score === "LOW"
                                    ? "border-rose-400/60 bg-rose-500/15 text-rose-200"
                                    : "border-border bg-secondary text-muted-foreground"
                            }`}
                          >
                            {conf.score}
                          </span>
                        </td>
                      )}
                    </tr>

                    {/* Calculation detail (click-to-expand) */}
                    {isSel && showCalc && selectedRow && (
                      <tr key={`${r.strike}-detail`} className="bg-amber-500/5">
                        <td colSpan={1 + expirations.length + 1 + (compareSpy ? 3 : 0)} className="p-3">
                          <div className="rounded border border-amber-500/30 bg-background/50 p-3">
                            <div className="mb-2 text-[10px] uppercase tracking-wider text-amber-300">
                              Calculation Breakdown · Strike {selectedRow.strike}
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-[10px] font-mono">
                                <thead>
                                  <tr className="text-muted-foreground">
                                    <th className="px-1 py-1 text-left">Expiration</th>
                                    <th className="px-1 py-1 text-right">Call OI</th>
                                    <th className="px-1 py-1 text-right">Put OI</th>
                                    <th className="px-1 py-1 text-right">Call γ</th>
                                    <th className="px-1 py-1 text-right">Put γ</th>
                                    <th className="px-1 py-1 text-right">Call GEX</th>
                                    <th className="px-1 py-1 text-right">Put GEX</th>
                                    <th className="px-1 py-1 text-right">Net GEX</th>
                                    <th className="px-1 py-1 text-left">Source</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {expirations.map((e) => {
                                    const c = selectedRow.byExp[e];
                                    const row = c?.row;
                                    return (
                                      <tr key={e} className="border-t border-border/30">
                                        <td className="px-1 py-1 text-left">{e}</td>
                                        <td className="px-1 py-1 text-right">{row?.callOI?.toLocaleString() ?? "—"}</td>
                                        <td className="px-1 py-1 text-right">{row?.putOI?.toLocaleString() ?? "—"}</td>
                                        <td className="px-1 py-1 text-right">{row?.callGamma ? row.callGamma.toExponential(2) : "—"}</td>
                                        <td className="px-1 py-1 text-right">{row?.putGamma ? row.putGamma.toExponential(2) : "—"}</td>
                                        <td className="px-1 py-1 text-right text-emerald-300">{formatGEX(c?.callGEX ?? 0)}</td>
                                        <td className="px-1 py-1 text-right text-rose-300">{formatGEX(c?.putGEX ?? 0)}</td>
                                        <td className={`px-1 py-1 text-right ${(c?.net ?? 0) >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
                                          {formatGEX(c?.net ?? 0)}
                                        </td>
                                        <td className="px-1 py-1 text-left text-muted-foreground">{row?.source ?? "—"}</td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                            <div className="mt-2 text-[9px] text-muted-foreground">
                              Method: <span className="text-foreground">GEX = γ × OI × 100 × Spot</span> ·
                              Net = Call GEX + Put GEX (puts negative) · Data Source:{" "}
                              <span className="text-foreground">{source === "CBOE" ? "CBOE Delayed Quotes" : source}</span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              <SummaryRow
                label="Total GEX"
                cells={summary.map((s) => formatGEX(s.total))}
                tones={summary.map((s) => (s.total > 0 ? "emerald" : s.total < 0 ? "rose" : "muted"))}
                pad={compareSpy ? 3 : 0}
              />
              <SummaryRow
                label="Strongest"
                cells={summary.map((s) => (s.strongest ? String(s.strongest.strike) : "—"))}
                pad={compareSpy ? 3 : 0}
              />
              <SummaryRow
                label="Largest +GEX"
                cells={summary.map((s) => (s.topPos ? `${s.topPos.strike}` : "—"))}
                subCells={summary.map((s) => (s.topPos ? formatGEX(s.topPos.net) : ""))}
                tones={summary.map(() => "emerald")}
                pad={compareSpy ? 3 : 0}
              />
              <SummaryRow
                label="Largest −GEX"
                cells={summary.map((s) => (s.topNeg ? `${s.topNeg.strike}` : "—"))}
                subCells={summary.map((s) => (s.topNeg ? formatGEX(s.topNeg.net) : ""))}
                tones={summary.map(() => "rose")}
                pad={compareSpy ? 3 : 0}
              />
            </tfoot>
          </table>
        </div>
      )}

      {/* Legend */}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
        <span>Levels:</span>
        {Object.entries(HIGHLIGHTS).map(([k, v]) => (
          <span key={k} className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${v.tone}`}>
            {v.label} <span className="opacity-70">{v.title}</span>
          </span>
        ))}
      </div>
    </section>
  );
}

function SummaryRow({
  label,
  cells,
  subCells,
  tones,
  pad = 0,
}: {
  label: string;
  cells: string[];
  subCells?: string[];
  tones?: string[];
  pad?: number;
}) {
  const tone = (t: string | undefined) =>
    t === "emerald"
      ? "text-emerald-300"
      : t === "rose"
        ? "text-rose-300"
        : "text-muted-foreground";
  return (
    <tr className="border-t border-border/50 text-[10px] uppercase tracking-wider text-muted-foreground">
      <td className="sticky left-0 z-10 bg-card py-1.5 pr-3 text-right">{label}</td>
      {cells.map((c, i) => (
        <td key={i} className={`px-1 py-1 text-center ${tone(tones?.[i])}`}>
          <div>{c}</div>
          {subCells?.[i] ? <div className="text-[9px] opacity-70">{subCells[i]}</div> : null}
        </td>
      ))}
      <td />
      {Array.from({ length: pad }).map((_, i) => (
        <td key={`pad-${i}`} />
      ))}
    </tr>
  );
}
