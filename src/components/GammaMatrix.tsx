// Gamma Matrix v2 — primary dashboard view.
//
// Rows: strikes (windowed ± N from spot). Columns: next N expirations.
// Each cell shows true Net GEX:
//   Net GEX = (γ_call·OI_call − γ_put·OI_put) × 100 × Spot
// Color scale: dark-red → red → neutral → green → dark-green.
// Values formatted: 1.2K / 125K / 14.2M / 1.1B.

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData } from "@/lib/options.functions";
import { computeGEX, formatGEX, gexCellColor, type GexRow } from "@/lib/gex-engine";

type SpxOverlay = {
  gammaWall: number | null;
  callWall: number | null;
  putWall: number | null;
  gammaFlip: number | null;
} | null;

type Props = {
  data: OptionsData;
  livePrice: number | null;
  /** How many expirations to load (including the currently selected one). */
  maxExpirations?: number;
  /** Default strikes above / below spot. */
  windowSize?: number;
  /** SPX structure projected onto SPY scale — renders as overlay tags on matching strikes. */
  spxOverlay?: SpxOverlay;
};

type SortKey = "strike" | "totalGamma" | "nearestExp";

type CellValue = {
  net: number;
  callGEX: number;
  putGEX: number;
};

type Row = {
  strike: number;
  byExp: Record<string, CellValue>;
  totalAbs: number;
  netTotal: number;
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

export function GammaMatrix({
  data,
  livePrice,
  maxExpirations = 5,
  windowSize = 35,
  spxOverlay = null,
}: Props) {
  const fetchFn = useServerFn(fetchOptions);
  const [sortBy, setSortBy] = useState<SortKey>("strike");
  const [windowN, setWindowN] = useState(windowSize);
  const price = livePrice ?? data.price;

  const targets = useMemo(() => {
    const list = data.expirations ?? [];
    const todayIso = new Date().toISOString().slice(0, 10);
    const upcoming = list.filter((e) => e.date >= todayIso).slice(0, maxExpirations);
    if (!upcoming.find((e) => e.date === data.expiration)) {
      upcoming.unshift({ date: data.expiration, unix: 0 });
    }
    return upcoming.slice(0, maxExpirations);
  }, [data.expirations, data.expiration, maxExpirations]);

  const query = useQuery({
    queryKey: ["gammaMatrix", data.ticker, targets.map((t) => t.date).join(",")],
    queryFn: async () => {
      const out: { expiration: string; rows: GexRow[] }[] = [];
      for (const t of targets) {
        try {
          const d =
            t.date === data.expiration
              ? data
              : await fetchFn({ data: { ticker: data.ticker, expiration: t.date } });
          const gex = computeGEX(d, price);
          out.push({ expiration: d.expiration, rows: gex.rows });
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

  const rows: Row[] = useMemo(() => {
    const sets = query.data ?? [];
    if (!sets.length) return [];
    const all = new Set<number>();
    for (const s of sets) for (const r of s.rows) all.add(r.strike);
    const list: Row[] = [];
    for (const strike of all) {
      const byExp: Record<string, CellValue> = {};
      let totalAbs = 0;
      let netTotal = 0;
      for (const s of sets) {
        const row = s.rows.find((r) => r.strike === strike);
        const callGEX = row?.callGEX ?? 0;
        const putGEX = row?.putGEX ?? 0;
        const net = callGEX + putGEX;
        byExp[s.expiration] = { net, callGEX, putGEX };
        totalAbs += Math.abs(net);
        netTotal += net;
      }
      list.push({ strike, byExp, totalAbs, netTotal });
    }
    return list;
  }, [query.data]);

  const windowed = useMemo(() => {
    const above = rows.filter((r) => r.strike > price).sort((a, b) => a.strike - b.strike).slice(0, windowN);
    const below = rows.filter((r) => r.strike < price).sort((a, b) => b.strike - a.strike).slice(0, windowN);
    const at = rows.filter((r) => r.strike === price);
    return [...below, ...at, ...above];
  }, [rows, price, windowN]);

  const sorted = useMemo(() => {
    const arr = windowed.slice();
    if (sortBy === "strike") arr.sort((a, b) => b.strike - a.strike);
    else if (sortBy === "totalGamma") arr.sort((a, b) => b.totalAbs - a.totalAbs);
    else if (sortBy === "nearestExp" && expirations[0]) {
      const e = expirations[0];
      arr.sort((a, b) => Math.abs(b.byExp[e]?.net ?? 0) - Math.abs(a.byExp[e]?.net ?? 0));
    }
    return arr;
  }, [windowed, sortBy, expirations]);

  const scale = useMemo(() => {
    let m = 0;
    for (const r of windowed) for (const e of expirations) {
      const v = Math.abs(r.byExp[e]?.net ?? 0);
      if (v > m) m = v;
    }
    return m || 1;
  }, [windowed, expirations]);

  // Per-expiration summary: total, strongest strike, largest +/-.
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

  // SPX→SPY overlay: tag strikes within 0.50 SPY pts of an SPX-converted level.
  const [showOverlay, setShowOverlay] = useState(true);
  const overlayTagsFor = (strike: number): { label: string; tone: string }[] => {
    if (!spxOverlay || !showOverlay) return [];
    const tags: { label: string; tone: string }[] = [];
    const near = (lvl: number | null) => lvl != null && Math.abs(strike - lvl) <= 0.5;
    if (near(spxOverlay.gammaWall)) tags.push({ label: "SPX·GW", tone: "border-violet-400/60 bg-violet-500/20 text-violet-100" });
    if (near(spxOverlay.callWall))  tags.push({ label: "SPX·CW", tone: "border-rose-400/60 bg-rose-500/20 text-rose-100" });
    if (near(spxOverlay.putWall))   tags.push({ label: "SPX·PW", tone: "border-emerald-400/60 bg-emerald-500/20 text-emerald-100" });
    if (near(spxOverlay.gammaFlip)) tags.push({ label: "SPX·Flip", tone: "border-sky-400/60 bg-sky-500/20 text-sky-100" });
    return tags;
  };


  useEffect(() => {
    (window as any).__gammaMatrix = {
      ticker: data.ticker,
      price,
      expirations,
      rows: rows.map((r) => ({ strike: r.strike, netTotal: r.netTotal, byExp: r.byExp })),
      summary,
      ts: new Date().toISOString(),
    };
  }, [data.ticker, price, expirations, rows, summary]);

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
            Multi-Expiration Gamma Matrix
          </h2>
          <p className="text-[10px] text-muted-foreground">
            Net GEX per strike per expiration · γ × OI × 100 × spot · full chain
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-muted-foreground">Sort:</span>
          {(["strike", "totalGamma", "nearestExp"] as SortKey[]).map((k) => (
            <button
              key={k}
              onClick={() => setSortBy(k)}
              className={`rounded-md border px-2 py-0.5 transition ${
                sortBy === k
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {k === "strike" ? "Strike" : k === "totalGamma" ? "Σ|γ|" : "Nearest Exp"}
            </button>
          ))}
          <span className="text-muted-foreground">·</span>
          <span className="text-muted-foreground">Window:</span>
          {[20, 35, 50].map((n) => (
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
          {spxOverlay && (
            <>
              <span className="text-muted-foreground">·</span>
              <button
                onClick={() => setShowOverlay((v) => !v)}
                className={`rounded-md border px-2 py-0.5 transition ${
                  showOverlay
                    ? "border-violet-400/60 bg-violet-500/15 text-violet-200"
                    : "border-border bg-secondary text-muted-foreground hover:text-foreground"
                }`}
                title="Show SPX-converted Gamma/Call/Put walls + Flip as overlay tags"
              >
                SPX→SPY Overlay
              </button>
            </>
          )}

        </div>
      </div>

      {query.isLoading && (
        <div className="py-8 text-center text-xs text-muted-foreground">Loading expirations…</div>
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
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => {
                const isSpot = price > 0 && Math.abs(r.strike - price) <= 0.51;
                const tags = overlayTagsFor(r.strike);
                return (
                  <tr key={r.strike} className={isSpot ? "ring-1 ring-primary/40" : ""}>
                    <td
                      className={`sticky left-0 z-10 bg-card py-1 pr-3 text-right ${
                        isSpot ? "text-primary font-bold" : "text-foreground"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1">
                        {tags.map((t) => (
                          <span
                            key={t.label}
                            className={`rounded border px-1 text-[8px] font-semibold uppercase tracking-wider ${t.tone}`}
                            title="SPX-converted level near this SPY strike"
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
                            className="inline-block min-w-[52px] rounded px-1.5 py-0.5 text-[10px]"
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
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <SummaryRow label="Total GEX" cells={summary.map((s) => formatGEX(s.total))} tones={summary.map((s) => s.total > 0 ? "emerald" : s.total < 0 ? "rose" : "muted")} />
              <SummaryRow label="Strongest" cells={summary.map((s) => (s.strongest ? String(s.strongest.strike) : "—"))} />
              <SummaryRow label="Largest +GEX" cells={summary.map((s) => (s.topPos ? `${s.topPos.strike}` : "—"))} subCells={summary.map((s) => (s.topPos ? formatGEX(s.topPos.net) : ""))} tones={summary.map(() => "emerald")} />
              <SummaryRow label="Largest −GEX" cells={summary.map((s) => (s.topNeg ? `${s.topNeg.strike}` : "—"))} subCells={summary.map((s) => (s.topNeg ? formatGEX(s.topNeg.net) : ""))} tones={summary.map(() => "rose")} />
            </tfoot>
          </table>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
        <span>Color scale:</span>
        <Swatch color="rgba(14,120,52,0.85)" label="Strong + GEX" />
        <Swatch color="rgba(60,170,90,0.45)" label="Mod + GEX" />
        <Swatch color="rgba(120,120,130,0.20)" label="Neutral" />
        <Swatch color="rgba(210,70,80,0.45)" label="Mod − GEX" />
        <Swatch color="rgba(150,30,40,0.85)" label="Strong − GEX" />
      </div>
    </section>
  );
}

function SummaryRow({
  label,
  cells,
  subCells,
  tones,
}: {
  label: string;
  cells: string[];
  subCells?: string[];
  tones?: string[];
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
    </tr>
  );
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="inline-block h-3 w-5 rounded" style={{ background: color }} />
      {label}
    </span>
  );
}
