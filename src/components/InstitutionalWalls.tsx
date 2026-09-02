// INSTITUTIONAL WALLS — AUTO INTRADAY.
//
// No expiration selector. The engine automatically loads every 0–5 DTE
// expiration for the selected instrument, weights nearer expirations more
// heavily, and derives all levels from the weighted strike table.
// SPY and SPX chains are never mixed; contracts are never double counted.

import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchIntradayChain, type IntradayChain } from "@/lib/intraday-chain.functions";
import { formatGEX } from "@/lib/gex-engine";
import { computeLevelSet, FORMULAS } from "@/lib/level-engine";
import {
  aggregateIntraday,
  dteFromIso,
  MAX_DTE,
  RANGE_FORMULA,
  WEIGHT_FORMULA,
  type IntradayRow,
} from "@/lib/intraday-walls";
import { fmtCTTime } from "@/lib/format-ct";

type Inst = "SPY" | "SPX";

const CALL_WALL_TIP =
  "Call Wall — nearby call-side positioning concentration (weighted OI + call gamma exposure, distance from spot, expiration weight).";
const PUT_WALL_TIP =
  "Put Wall — nearby put-side positioning concentration (weighted OI + put gamma exposure, distance from spot, expiration weight).";
const MAGNET_TIP =
  "Magnet — independent composite of combined weighted OI, positive net gamma, neighbouring-strike clustering and distance from spot.";
const GAMMA_WALL_TIP =
  "Gamma Wall — strike carrying the largest absolute weighted net gamma exposure inside the intraday window.";

function fmtAge(ts: string | null): string {
  if (!ts) return "—";
  const m = (Date.now() - new Date(ts).getTime()) / 60_000;
  if (m < 90) return `${Math.max(0, Math.round(m))}m old`;
  const h = m / 60;
  return h < 48 ? `${h.toFixed(1)}h old` : `${(h / 24).toFixed(1)}d old`;
}

export function InstitutionalWalls({
  spyAnchor,
  spxRatio,
}: {
  /** Live SPY price used as the spot for SPY levels. */
  spyAnchor: number | null;
  /** Calibrated SPX/SPY ratio, used only to translate SPX levels to approx SPY. */
  spxRatio: number | null;
}) {
  const [inst, setInst] = useState<Inst>("SPY");
  const [details, setDetails] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);

  const chainFn = useServerFn(fetchIntradayChain);

  // 1. Nearest expiration — also gives us the full expiration ladder.
  const base = useQuery<IntradayChain>({
    queryKey: ["intraday-chain", inst, "nearest"],
    queryFn: () => chainFn({ data: { inst } }),
    refetchInterval: 120_000,
    staleTime: 60_000,
    retry: 1,
  });

  // 2. Every additional expiration inside the 0–5 DTE intraday window.
  const targets = useMemo(() => {
    const all = base.data?.expirations ?? [];
    return all.filter((e) => {
      const d = dteFromIso(e);
      return d >= 0 && d <= MAX_DTE && e !== base.data?.expiration;
    });
  }, [base.data]);

  const extra = useQueries({
    queries: targets.map((e) => ({
      queryKey: ["intraday-chain", inst, e],
      queryFn: () => chainFn({ data: { inst, expiration: e } }),
      refetchInterval: 120_000,
      staleTime: 60_000,
      retry: 1,
    })),
  });

  const chains = useMemo(() => {
    const list: IntradayChain[] = [];
    if (base.data) list.push(base.data);
    for (const q of extra) if (q.data) list.push(q.data as IntradayChain);
    const seen = new Set<string>();
    return list.filter((c) => (seen.has(c.expiration) ? false : (seen.add(c.expiration), true)));
  }, [base.data, extra.map((q) => (q.data as IntradayChain | undefined)?.expiration).join(",")]);

  const spot = inst === "SPY" ? (spyAnchor ?? base.data?.spot ?? null) : (base.data?.spot ?? null);

  const agg = useMemo(
    () => (chains.length && spot ? aggregateIntraday({ chains, spot }) : null),
    [chains, spot],
  );

  const levels = useMemo(
    () =>
      agg
        ? computeLevelSet({
            rows: agg.inWindow,
            spot: agg.spot,
            windowPct: null,
            expirations: agg.expirations.map((e) => e.expiration),
          })
        : null,
    [agg],
  );

  const maxNet = agg?.inWindow.reduce<IntradayRow | null>((b, r) => (b == null || r.netGEX > b.netGEX ? r : b), null) ?? null;
  const minNet = agg?.inWindow.reduce<IntradayRow | null>((b, r) => (b == null || r.netGEX < b.netGEX ? r : b), null) ?? null;
  const rowByStrike = (k: number | null) =>
    k == null ? null : (agg?.rows.find((r) => r.strike === k) ?? null);

  const rows =
    levels && agg
      ? [
          { key: "callWall", label: "Call Wall", level: levels.callWall.strike, tip: CALL_WALL_TIP, tone: "call" as const, detail: rowByStrike(levels.callWall.strike) },
          { key: "putWall", label: "Put Wall", level: levels.putWall.strike, tip: PUT_WALL_TIP, tone: "put" as const, detail: rowByStrike(levels.putWall.strike) },
          {
            key: "gammaWall",
            label: "Gamma Wall",
            level: levels.gammaWall.strike,
            tip: GAMMA_WALL_TIP,
            value: levels.gammaWall.netGEX != null ? `$${formatGEX(levels.gammaWall.netGEX)}` : undefined,
            detail: rowByStrike(levels.gammaWall.strike),
          },
          {
            key: "magnet",
            label: "Magnet",
            level: levels.magnet.strike,
            tip: MAGNET_TIP,
            value: levels.magnet.strike != null ? `Confidence ${levels.magnet.confidenceLabel}` : undefined,
            detail: rowByStrike(levels.magnet.strike),
          },
          {
            key: "posGex",
            label: "Largest + GEX",
            level: maxNet && maxNet.netGEX > 0 ? maxNet.strike : null,
            tip: "Strike with the highest positive weighted net GEX (MAX, not absolute value).",
            tone: "pos" as const,
            value: maxNet && maxNet.netGEX > 0 ? `+$${formatGEX(maxNet.netGEX)}` : undefined,
            detail: maxNet,
          },
          {
            key: "negGex",
            label: "Largest − GEX",
            level: minNet && minNet.netGEX < 0 ? minNet.strike : null,
            tip: "Strike with the lowest (most negative) weighted net GEX (MIN, not absolute value).",
            tone: "neg" as const,
            value: minNet && minNet.netGEX < 0 ? `-$${formatGEX(Math.abs(minNet.netGEX))}` : undefined,
            detail: minNet,
          },
          {
            key: "flip",
            label: "Gamma Flip",
            level: agg.gammaFlip.strike,
            tip: FORMULAS.gammaFlip,
            note: agg.gammaFlip.strike == null ? (agg.gammaFlip.note ?? "No reliable nearby gamma flip") : null,
            detail: null,
          },
        ]
      : [];

  const quality = agg?.quality ?? null;
  const loading = base.isLoading || extra.some((q) => q.isLoading);
  const noOI = !!agg && agg.rows.length > 0 && agg.excludedNoOI >= agg.contracts;

  return (
    <section className="rounded-lg border border-border bg-card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-foreground">
          Institutional Walls
        </h2>
        <div className="flex items-center gap-1">
          {(["SPY", "SPX"] as const).map((i) => (
            <button
              key={i}
              onClick={() => setInst(i)}
              className={`rounded-md border px-2 py-0.5 text-[11px] ${
                inst === i
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {i}
            </button>
          ))}
        </div>
        <span
          className="rounded border border-primary/40 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-primary"
          title={`${WEIGHT_FORMULA}\n\n${RANGE_FORMULA}`}
        >
          Auto Intraday · 0–{MAX_DTE} DTE
        </span>
        {quality && (
          <span
            className={`ml-auto rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
              quality.level === "HIGH"
                ? "border-emerald-500/40 text-emerald-300"
                : quality.level === "MEDIUM"
                  ? "border-amber-500/40 text-amber-300"
                  : "border-rose-500/40 text-rose-300"
            }`}
            title={quality.reasons.join("\n")}
          >
            Data {quality.level} · {quality.score}
          </span>
        )}
      </header>

      {base.isError && (
        <div className="px-3 py-3 text-[12px] text-rose-300">
          {inst} option chain unavailable — {(base.error as Error)?.message ?? "fetch failed"}.
        </div>
      )}
      {loading && !agg && (
        <div className="px-3 py-3 text-[12px] text-muted-foreground">Loading {inst} 0–{MAX_DTE} DTE chains…</div>
      )}
      {noOI && (
        <div className="border-b border-border px-3 py-2 text-[11px] text-amber-300">
          No open interest available for any near-term {inst} expiration yet — walls stay hidden rather than showing
          zero-OI levels.
        </div>
      )}
      {agg?.oiCarried && !noOI && (
        <div className="border-b border-border px-3 py-1.5 text-[11px] text-amber-300">
          Open interest carried forward from the last published snapshot ({fmtAge(agg.oiAsOf)}) — OI is not a live
          field. Prices, IV and gamma are current.
        </div>
      )}

      {agg && levels && (
        <div className="divide-y divide-border/60">
          {rows.map((r) => {
            const dist = r.level != null ? r.level - agg.spot : null;
            const open = openRow === r.key;
            return (
              <div key={r.key}>
                <button
                  onClick={() => setOpenRow(open ? null : r.key)}
                  className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left hover:bg-secondary/40"
                  title={r.tip}
                >
                  <span className="w-28 shrink-0 text-[11px] text-muted-foreground">{r.label}</span>
                  {r.level == null ? (
                    <span className="font-mono text-[12px] text-muted-foreground">{(r as any).note ?? "—"}</span>
                  ) : (
                    <>
                      <span
                        className={`font-mono text-[15px] leading-none ${
                          (r as any).tone === "call" || (r as any).tone === "pos"
                            ? "text-emerald-300"
                            : (r as any).tone === "put" || (r as any).tone === "neg"
                              ? "text-rose-300"
                              : "text-foreground"
                        }`}
                      >
                        {fmtLevel(r.level, inst)}
                      </span>
                      {dist != null && (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {dist >= 0 ? "+" : ""}
                          {dist.toFixed(2)} / {dist >= 0 ? "+" : ""}
                          {((dist / agg.spot) * 100).toFixed(2)}%
                        </span>
                      )}
                      {inst === "SPX" && spxRatio ? (
                        <span className="font-mono text-[11px] text-primary" title="SPX level ÷ calibrated SPX/SPY ratio">
                          ≈ SPY {(r.level / spxRatio).toFixed(2)}
                        </span>
                      ) : null}
                      {(r as any).value && (
                        <span className="ml-auto font-mono text-[11px] text-muted-foreground">{(r as any).value}</span>
                      )}
                    </>
                  )}
                </button>
                {open && r.detail && (
                  <div className="space-y-1 bg-secondary/30 px-3 py-2 font-mono text-[11px] text-muted-foreground">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 sm:grid-cols-4">
                      <span>Strike {fmtLevel(r.detail.strike, inst)}</span>
                      <span className="text-emerald-300">Call GEX +${formatGEX(r.detail.callGEX)}</span>
                      <span className="text-rose-300">Put GEX -${formatGEX(Math.abs(r.detail.putGEX))}</span>
                      <span className={r.detail.netGEX >= 0 ? "text-emerald-300" : "text-rose-300"}>
                        Net GEX {r.detail.netGEX >= 0 ? "+" : "-"}${formatGEX(Math.abs(r.detail.netGEX))}
                      </span>
                      <span>Weighted call OI {r.detail.callOI.toLocaleString()}</span>
                      <span>Weighted put OI {r.detail.putOI.toLocaleString()}</span>
                      <span>Raw call OI {r.detail.rawCallOI.toLocaleString()}</span>
                      <span>Raw put OI {r.detail.rawPutOI.toLocaleString()}</span>
                    </div>
                    <div className="space-y-0.5">
                      {r.detail.perExp
                        .slice()
                        .sort((a, b) => a.dte - b.dte)
                        .map((e) => (
                          <div key={e.expiration} className="flex flex-wrap gap-x-3">
                            <span className="text-foreground">{e.expiration}</span>
                            <span>{e.dte}DTE · w {e.weight.toFixed(2)}</span>
                            <span>C OI {e.callOI == null ? "n/a" : e.callOI.toLocaleString()}</span>
                            <span>P OI {e.putOI == null ? "n/a" : e.putOI.toLocaleString()}</span>
                            <span className={e.netGEX >= 0 ? "text-emerald-300" : "text-rose-300"}>
                              Net {e.netGEX >= 0 ? "+" : "-"}${formatGEX(Math.abs(e.netGEX))}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-1 font-mono text-[10px] text-muted-foreground">
        <span>Spot {spot != null ? spot.toFixed(2) : "—"}</span>
        <span>Exps {agg ? agg.expirations.map((e) => `${e.dte}D`).join(" ") : "—"}</span>
        <span title={RANGE_FORMULA}>Window ±{agg ? (agg.windowPct * 100).toFixed(2) : "—"}%</span>
        <span>Quotes {agg?.marketAsOf ? fmtCTTime(agg.marketAsOf, true) : "—"}</span>
        <span title="Open interest is published periodically, not live.">
          OI {agg?.oiAsOf ? `${fmtCTTime(agg.oiAsOf, true)} (${fmtAge(agg.oiAsOf)})` : "—"}
        </span>
        <button
          onClick={() => setDetails((d) => !d)}
          className="ml-auto rounded-md border border-border bg-secondary px-2 py-0.5 text-[10px] hover:text-foreground"
        >
          {details ? "Hide details" : "Details"}
        </button>
      </div>

      {details && agg && levels && (
        <div className="space-y-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          <div className="grid gap-x-4 gap-y-0.5 font-mono sm:grid-cols-2">
            <span>Instrument: {inst} (chains never combined)</span>
            <span>Feed: {chains[0]?.feed ?? "—"}</span>
            <span>Contracts scanned: {agg.contracts}</span>
            <span>Excluded — no valid OI: {agg.excludedNoOI}</span>
            <span>Excluded — outside window: {agg.excludedOutOfRange} strikes</span>
            <span>Strikes in window: {agg.inWindow.length}</span>
            <span>
              ATM IV: {agg.atmIV != null ? `${(agg.atmIV * 100).toFixed(1)}%` : "—"} · expected 1-day move{" "}
              {agg.expectedMovePct != null ? `${(agg.expectedMovePct * 100).toFixed(2)}%` : "—"}
            </span>
            <span>
              Gamma flip scan range: {agg.gammaFlip.lo.toFixed(2)} – {agg.gammaFlip.hi.toFixed(2)}
            </span>
          </div>

          <table className="w-full font-mono text-[10px]">
            <thead className="text-muted-foreground">
              <tr className="text-left">
                <th className="py-0.5 pr-2">Expiration</th>
                <th className="pr-2">DTE</th>
                <th className="pr-2">Weight</th>
                <th className="pr-2">Strikes</th>
                <th className="pr-2">OI as of</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {agg.expirations.map((e) => (
                <tr key={e.expiration} className="border-t border-border/50">
                  <td className="py-0.5 pr-2 text-foreground">{e.expiration}</td>
                  <td className="pr-2">{e.dte}</td>
                  <td className="pr-2">{e.weight.toFixed(3)}</td>
                  <td className="pr-2">{e.strikes}</td>
                  <td className="pr-2">{e.oiAsOf ? fmtCTTime(e.oiAsOf, true) : "n/a"}</td>
                  <td className={e.oiCarried ? "text-amber-300" : ""}>{e.oiCarried ? "carried forward" : "live snapshot"}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {quality && (
            <ul className="list-disc pl-4">
              {quality.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}

          <div className="space-y-1">
            <p>{WEIGHT_FORMULA}</p>
            <p>{RANGE_FORMULA}</p>
            <p>
              Contract GEX: call = +γ·OI·100·S, put = −γ·OI·100·S, each multiplied by its expiration weight before
              being summed per strike. Contracts without a valid open-interest value are excluded, never treated as
              zero.
            </p>
            <p>{FORMULAS.callWall}</p>
            <p>{FORMULAS.putWall}</p>
            <p>{FORMULAS.gammaWall}</p>
            <p>{FORMULAS.magnet}</p>
            <p>{FORMULAS.gammaFlip}</p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full font-mono text-[10px]">
              <thead className="text-muted-foreground">
                <tr className="text-left">
                  <th className="py-0.5 pr-2">Strike</th>
                  <th className="pr-2">W Call OI</th>
                  <th className="pr-2">W Put OI</th>
                  <th className="pr-2">Call GEX</th>
                  <th className="pr-2">Put GEX</th>
                  <th>Net GEX</th>
                </tr>
              </thead>
              <tbody>
                {[...agg.inWindow]
                  .sort((a, b) => Math.abs(b.netGEX) - Math.abs(a.netGEX))
                  .slice(0, 10)
                  .map((r) => (
                    <tr key={r.strike} className="border-t border-border/50">
                      <td className="py-0.5 pr-2 text-foreground">{fmtLevel(r.strike, inst)}</td>
                      <td className="pr-2">{r.callOI.toLocaleString()}</td>
                      <td className="pr-2">{r.putOI.toLocaleString()}</td>
                      <td className="pr-2 text-emerald-300">+${formatGEX(r.callGEX)}</td>
                      <td className="pr-2 text-rose-300">-${formatGEX(Math.abs(r.putGEX))}</td>
                      <td className={r.netGEX >= 0 ? "text-emerald-300" : "text-rose-300"}>
                        {r.netGEX >= 0 ? "+" : "-"}${formatGEX(Math.abs(r.netGEX))}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function fmtLevel(n: number, inst: Inst): string {
  return inst === "SPX" ? n.toFixed(0) : n.toFixed(2);
}
