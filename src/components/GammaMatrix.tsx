// Gamma Matrix — primary dashboard view.
// Rows: strikes (35 above / 35 below spot). Columns: next N expirations.
// Each cell shows net gamma pressure (callGammaScore - putGammaScore) for
// that strike at that expiration, color-scaled dark-red → red → neutral →
// green → dark-green. Includes compact Key Levels bar, sortable header,
// and a summary row (total gamma + strongest strike per expiration).

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData, type StrikeRow } from "@/lib/options.functions";
import { computeExpirationMetrics } from "@/lib/expiration-engine";

type Props = {
  data: OptionsData;
  livePrice: number | null;
  /** How many expirations to load (including the currently selected one). */
  maxExpirations?: number;
  /** How many strikes above / below spot to show by default. */
  windowSize?: number;
};

type SortKey = "strike" | "totalGamma" | "nearestExp";

type CellValue = {
  /** Net gamma score: call − put. Positive = supportive, negative = destabilizing. */
  net: number;
  call: number;
  put: number;
};

type Row = {
  strike: number;
  byExp: Record<string, CellValue>;
  total: number; // sum of |net| across expirations (for sorting)
  netTotal: number; // signed sum across expirations
};

function fmtInt(n: number) {
  if (!isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return Math.round(n).toLocaleString();
}

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

/** Color from -1..+1 across the dark-red → neutral → dark-green scale. */
function cellStyle(intensity: number): { bg: string; fg: string } {
  const i = Math.max(-1, Math.min(1, intensity));
  const a = Math.abs(i);
  if (a < 0.08) return { bg: "rgba(120,120,120,0.10)", fg: "rgb(190,190,200)" };
  if (i > 0) {
    // green
    if (a > 0.6) return { bg: `rgba(16,140,60,${0.55 + a * 0.35})`, fg: "rgb(225,255,235)" };
    return { bg: `rgba(60,180,90,${0.18 + a * 0.45})`, fg: "rgb(220,255,225)" };
  }
  // red
  if (a > 0.6) return { bg: `rgba(170,30,40,${0.55 + a * 0.35})`, fg: "rgb(255,225,225)" };
  return { bg: `rgba(220,70,80,${0.18 + a * 0.45})`, fg: "rgb(255,225,225)" };
}

export function GammaMatrix({ data, livePrice, maxExpirations = 5, windowSize = 35 }: Props) {
  const fetchFn = useServerFn(fetchOptions);
  const [sortBy, setSortBy] = useState<SortKey>("strike");
  const [aboveCount, setAboveCount] = useState(windowSize);
  const [belowCount, setBelowCount] = useState(windowSize);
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
      const out: { expiration: string; strikes: StrikeRow[] }[] = [];
      for (const t of targets) {
        try {
          const d =
            t.date === data.expiration
              ? data
              : await fetchFn({ data: { ticker: data.ticker, expiration: t.date } });
          out.push({ expiration: d.expiration, strikes: d.strikes });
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

  // Build union of strikes across loaded expirations.
  const rows: Row[] = useMemo(() => {
    const sets = query.data ?? [];
    if (!sets.length) return [];
    const allStrikes = new Set<number>();
    for (const s of sets) for (const r of s.strikes) allStrikes.add(r.strike);
    const list: Row[] = [];
    for (const strike of allStrikes) {
      const byExp: Record<string, CellValue> = {};
      let total = 0;
      let netTotal = 0;
      for (const s of sets) {
        const row = s.strikes.find((r) => r.strike === strike);
        const call = row?.callGammaScore ?? 0;
        const put = row?.putGammaScore ?? 0;
        const net = call - put;
        byExp[s.expiration] = { net, call, put };
        total += Math.abs(net);
        netTotal += net;
      }
      list.push({ strike, byExp, total, netTotal });
    }
    return list;
  }, [query.data]);

  // Apply window: 35 above / 35 below spot.
  const windowed = useMemo(() => {
    const above = rows.filter((r) => r.strike > price).sort((a, b) => a.strike - b.strike).slice(0, aboveCount);
    const below = rows.filter((r) => r.strike < price).sort((a, b) => b.strike - a.strike).slice(0, belowCount);
    const atOrBelow = rows.filter((r) => r.strike === price);
    return [...below, ...atOrBelow, ...above];
  }, [rows, price, aboveCount, belowCount]);

  const sorted = useMemo(() => {
    const arr = windowed.slice();
    if (sortBy === "strike") arr.sort((a, b) => b.strike - a.strike); // descending visual
    else if (sortBy === "totalGamma") arr.sort((a, b) => b.total - a.total);
    else if (sortBy === "nearestExp" && expirations[0]) {
      const e = expirations[0];
      arr.sort(
        (a, b) => Math.abs(b.byExp[e]?.net ?? 0) - Math.abs(a.byExp[e]?.net ?? 0),
      );
    }
    return arr;
  }, [windowed, sortBy, expirations]);

  // Scale for color mapping — global max abs across the visible window.
  const scale = useMemo(() => {
    let m = 0;
    for (const r of windowed) for (const e of expirations) {
      const v = Math.abs(r.byExp[e]?.net ?? 0);
      if (v > m) m = v;
    }
    return m || 1;
  }, [windowed, expirations]);

  // Per-expiration totals + strongest strike.
  const summary = useMemo(() => {
    return expirations.map((e) => {
      let total = 0;
      let strongest: { strike: number; net: number } | null = null;
      for (const r of rows) {
        const c = r.byExp[e];
        if (!c) continue;
        total += c.net;
        if (!strongest || Math.abs(c.net) > Math.abs(strongest.net)) {
          strongest = { strike: r.strike, net: c.net };
        }
      }
      return { exp: e, total, strongest };
    });
  }, [rows, expirations]);

  // Key levels from the current expiration only (compact bar).
  const keyLevels = useMemo(() => computeExpirationMetrics(data), [data]);

  // Publish to window so AI Review / pressure map can consume.
  useEffect(() => {
    (window as any).__gammaMatrix = {
      ticker: data.ticker,
      price,
      expirations,
      rows: rows.map((r) => ({
        strike: r.strike,
        netTotal: r.netTotal,
        byExp: r.byExp,
      })),
      summary,
      keyLevels,
      ts: new Date().toISOString(),
    };
  }, [data.ticker, price, expirations, rows, summary, keyLevels]);

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
      {/* Compact Key Levels strip */}
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-[11px] font-mono">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Key Levels</span>
        <KL label="Gamma Wall" value={keyLevels.gammaWall} tone="violet" />
        <KL label="Call Wall" value={keyLevels.callWall} tone="rose" />
        <KL label="Put Wall" value={keyLevels.putWall} tone="emerald" />
        <KL label="Magnet" value={keyLevels.magnet} tone="amber" />
        <KL label="Gamma Flip" value={keyLevels.gammaFlipZone} tone="sky" />
        <span className="ml-auto text-muted-foreground">
          Spot <span className="text-foreground">${fmt(price)}</span>
        </span>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
            Gamma Matrix
          </h2>
          <p className="text-[10px] text-muted-foreground">
            Net gamma per strike per expiration · full chain · positive = supportive · negative = destabilizing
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
              {k === "strike" ? "Strike" : k === "totalGamma" ? "Total γ" : "Nearest Exp"}
            </button>
          ))}
          <span className="text-muted-foreground">·</span>
          <span className="text-muted-foreground">Window:</span>
          {[15, 25, 35, 50].map((n) => (
            <button
              key={n}
              onClick={() => {
                setAboveCount(n);
                setBelowCount(n);
              }}
              className={`rounded-md border px-2 py-0.5 transition ${
                aboveCount === n
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              ±{n}
            </button>
          ))}
        </div>
      </div>

      {query.isLoading && (
        <div className="py-8 text-center text-xs text-muted-foreground">
          Loading expirations…
        </div>
      )}

      {!query.isLoading && expirations.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] font-mono">
            <thead>
              <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="sticky left-0 z-10 bg-card py-1.5 pr-3 text-right">Strike</th>
                {expirations.map((e) => (
                  <th key={e} className="px-1.5 py-1.5 text-center">
                    {e.slice(5)}
                  </th>
                ))}
                <th className="px-1.5 py-1.5 text-center text-muted-foreground/80">Net</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => {
                const isSpot =
                  price > 0 && Math.abs(r.strike - price) <= 0.51;
                return (
                  <tr key={r.strike} className={isSpot ? "ring-1 ring-primary/40" : ""}>
                    <td
                      className={`sticky left-0 z-10 bg-card py-1 pr-3 text-right ${
                        isSpot ? "text-primary font-bold" : "text-foreground"
                      }`}
                    >
                      {r.strike}
                      {isSpot && <span className="ml-1 text-[9px] uppercase">spot</span>}
                    </td>
                    {expirations.map((e) => {
                      const c = r.byExp[e];
                      const net = c?.net ?? 0;
                      const style = cellStyle(net / scale);
                      return (
                        <td
                          key={e}
                          className="px-1 py-1 text-center"
                          title={`${e} · call γ ${fmtInt(c?.call ?? 0)} / put γ ${fmtInt(c?.put ?? 0)}`}
                        >
                          <span
                            className="inline-block min-w-[44px] rounded px-1.5 py-0.5 text-[10px]"
                            style={{ background: style.bg, color: style.fg }}
                          >
                            {net === 0 ? "·" : fmtInt(net)}
                          </span>
                        </td>
                      );
                    })}
                    <td
                      className={`px-1 py-1 text-center text-[10px] ${
                        r.netTotal > 0 ? "text-emerald-300" : r.netTotal < 0 ? "text-rose-300" : "text-muted-foreground"
                      }`}
                    >
                      {fmtInt(r.netTotal)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                <td className="sticky left-0 z-10 bg-card py-1.5 pr-3 text-right">Total γ</td>
                {summary.map((s) => (
                  <td
                    key={s.exp}
                    className={`px-1 py-1 text-center ${
                      s.total > 0 ? "text-emerald-300" : s.total < 0 ? "text-rose-300" : "text-muted-foreground"
                    }`}
                  >
                    {fmtInt(s.total)}
                  </td>
                ))}
                <td />
              </tr>
              <tr className="text-[10px] uppercase tracking-wider text-muted-foreground">
                <td className="sticky left-0 z-10 bg-card py-1.5 pr-3 text-right">Strongest</td>
                {summary.map((s) => (
                  <td key={s.exp} className="px-1 py-1 text-center text-foreground">
                    {s.strongest ? s.strongest.strike : "—"}
                  </td>
                ))}
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* Legend */}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
        <span>Color scale:</span>
        <Swatch color="rgba(16,140,60,0.85)" label="Strong + γ" />
        <Swatch color="rgba(60,180,90,0.45)" label="Mod + γ" />
        <Swatch color="rgba(120,120,120,0.20)" label="Neutral" />
        <Swatch color="rgba(220,70,80,0.45)" label="Mod − γ" />
        <Swatch color="rgba(170,30,40,0.85)" label="Strong − γ" />
      </div>
    </section>
  );
}

function KL({ label, value, tone }: { label: string; value: number | null; tone: string }) {
  const toneCls: Record<string, string> = {
    violet: "border-violet-500/40 bg-violet-500/10 text-violet-200",
    rose: "border-rose-500/40 bg-rose-500/10 text-rose-200",
    emerald: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
    amber: "border-amber-500/40 bg-amber-500/10 text-amber-200",
    sky: "border-sky-500/40 bg-sky-500/10 text-sky-200",
  };
  return (
    <span className={`rounded-md border px-2 py-0.5 ${toneCls[tone] ?? ""}`}>
      <span className="text-[9px] uppercase tracking-wider opacity-70">{label}</span>{" "}
      <span className="font-bold">{value != null ? value : "—"}</span>
    </span>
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
