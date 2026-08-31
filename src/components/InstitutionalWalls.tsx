// INSTITUTIONAL WALLS — one compact card.
// SPY and SPX chains stay strictly separate; every level is derived from the
// canonical strike-level GEX table (gex-engine → level-engine).

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData } from "@/lib/options.functions";
import { fetchCboeSpxChain } from "@/lib/cboe.functions";
import { computeGEX, formatGEX, type GexRow } from "@/lib/gex-engine";
import { computeGammaFlipCurve, computeLevelSet, FORMULAS } from "@/lib/level-engine";
import { fmtCTTime } from "@/lib/format-ct";

type Inst = "SPY" | "SPX";

const CALL_WALL_TIP =
  "Call Wall is based on nearby call-side positioning concentration using OI, gamma exposure, distance from spot, and expiration relevance.";
const PUT_WALL_TIP =
  "Put Wall is based on nearby put-side positioning concentration using OI, gamma exposure, distance from spot, and expiration relevance.";
const MAGNET_TIP =
  "Magnet is an independent composite of combined OI concentration, positive net gamma, neighbouring-strike clustering, and distance from spot.";
const GAMMA_WALL_TIP =
  "Gamma Wall is the strike carrying the largest absolute net gamma exposure in the selected window.";

/** ±3% of spot — the window used for wall candidates. */
const WINDOW_PCT = 0.03;

function useChain(inst: Inst, expiration: string | undefined) {
  const spyFn = useServerFn(fetchOptions);
  const spxFn = useServerFn(fetchCboeSpxChain);
  return useQuery<OptionsData>({
    queryKey: ["walls-chain", inst, expiration ?? "default"],
    queryFn: () =>
      inst === "SPY"
        ? spyFn({ data: { ticker: "SPY", expiration } })
        : spxFn({ data: { expiration } }),
    refetchInterval: 120_000,
    staleTime: 60_000,
    retry: 1,
  });
}

type Row = {
  key: string;
  label: string;
  level: number | null;
  tip: string;
  tone?: "call" | "put" | "pos" | "neg";
  value?: string;
  detail?: GexRow | null;
  note?: string | null;
};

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
  const [exp, setExp] = useState<Record<Inst, string | undefined>>({ SPY: undefined, SPX: undefined });
  const [details, setDetails] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);

  const q = useChain(inst, exp[inst]);
  const data = q.data ?? null;

  const gex = useMemo(
    () => (data ? computeGEX(data, inst === "SPY" ? spyAnchor : null) : null),
    [data, inst, spyAnchor],
  );

  const levels = useMemo(
    () =>
      gex && data
        ? computeLevelSet({
            rows: gex.rows,
            spot: gex.spot,
            windowPct: WINDOW_PCT,
            expirations: [data.expiration],
          })
        : null,
    [gex, data],
  );

  const flip = useMemo(
    () =>
      data && gex
        ? computeGammaFlipCurve({ strikes: data.strikes, spot: gex.spot, expirationIso: data.expiration })
        : null,
    [data, gex],
  );

  const inWindow = useMemo(
    () => (gex ? gex.rows.filter((r) => Math.abs(r.strike - gex.spot) <= gex.spot * WINDOW_PCT) : []),
    [gex],
  );
  const maxNet = inWindow.reduce<GexRow | null>((b, r) => (b == null || r.netGEX > b.netGEX ? r : b), null);
  const minNet = inWindow.reduce<GexRow | null>((b, r) => (b == null || r.netGEX < b.netGEX ? r : b), null);

  const rowByStrike = (k: number | null) => (k == null ? null : gex?.rows.find((r) => r.strike === k) ?? null);

  const rows: Row[] = levels
    ? [
        {
          key: "callWall",
          label: "Call Wall",
          level: levels.callWall.strike,
          tip: CALL_WALL_TIP,
          tone: "call",
          detail: rowByStrike(levels.callWall.strike),
        },
        {
          key: "putWall",
          label: "Put Wall",
          level: levels.putWall.strike,
          tip: PUT_WALL_TIP,
          tone: "put",
          detail: rowByStrike(levels.putWall.strike),
        },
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
          tip: "Strike with the highest positive net GEX (MAX of net GEX, not ranked by absolute value).",
          tone: "pos",
          value: maxNet && maxNet.netGEX > 0 ? `+$${formatGEX(maxNet.netGEX)}` : undefined,
          detail: maxNet,
        },
        {
          key: "negGex",
          label: "Largest − GEX",
          level: minNet && minNet.netGEX < 0 ? minNet.strike : null,
          tip: "Strike with the lowest (most negative) net GEX (MIN of net GEX, not ranked by absolute value).",
          tone: "neg",
          value: minNet && minNet.netGEX < 0 ? `-$${formatGEX(Math.abs(minNet.netGEX))}` : undefined,
          detail: minNet,
        },
      ]
    : [];

  if (gex && flip) {
    const reliable = gex.gammaFlipConfidence === "high" && flip.confidenceLabel === "High" && flip.strike != null;
    rows.push({
      key: "flip",
      label: "Gamma Flip",
      level: reliable ? flip.strike : null,
      tip: FORMULAS.gammaFlip,
      note: reliable ? null : (flip.note ?? gex.gammaFlipNote ?? "No reliable nearby Gamma Flip"),
    });
  }

  const spot = gex?.spot ?? null;
  const snapTs = data?.providerTimestamp ?? data?.localFetchTimestamp ?? data?.cachedAt ?? null;
  const totalOI = inWindow.reduce((s, r) => s + r.callOI + r.putOI, 0);
  const noOI = !!gex && inWindow.length > 0 && totalOI === 0;
  const baseQuality = dataQuality(data, gex, inWindow.length, snapTs);
  const quality = noOI
    ? {
        level: "LOW" as const,
        reasons: ["No open interest reported for this expiration — levels cannot be derived.", ...baseQuality.reasons],
      }
    : baseQuality;

  const expOptions = (data?.expirations ?? []).slice(0, 6);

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
        {expOptions.length > 0 && (
          <select
            value={exp[inst] ?? data?.expiration ?? ""}
            onChange={(e) => setExp((s) => ({ ...s, [inst]: e.target.value }))}
            className="rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground outline-none"
            title="Expiration used for every level in this card"
          >
            {expOptions.map((e) => (
              <option key={e.date} value={e.date}>
                {e.date}
              </option>
            ))}
          </select>
        )}
        <span
          className={`ml-auto rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
            quality.level === "HIGH"
              ? "border-emerald-500/40 text-emerald-300"
              : quality.level === "MEDIUM"
                ? "border-amber-500/40 text-amber-300"
                : "border-rose-500/40 text-rose-300"
          }`}
          title={quality.reasons.join("\n") || "All data checks passed."}
        >
          Data {quality.level}
        </span>
      </header>

      {q.isError && (
        <div className="px-3 py-3 text-[12px] text-rose-300">
          {inst} option chain unavailable — {(q.error as Error)?.message ?? "fetch failed"}.
        </div>
      )}
      {q.isLoading && <div className="px-3 py-3 text-[12px] text-muted-foreground">Loading {inst} chain…</div>}
      {noOI && (
        <div className="border-b border-border px-3 py-2 text-[11px] text-amber-300">
          No open interest reported for {inst} {data?.expiration} — walls are unavailable for this expiration. Select
          another expiration above.
        </div>
      )}

      {levels && spot != null && (
        <div className="divide-y divide-border/60">
          {rows.map((r) => {
            const dist = r.level != null && spot ? r.level - spot : null;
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
                    <span className="font-mono text-[12px] text-muted-foreground">{r.note ?? "—"}</span>
                  ) : (
                    <>
                      <span
                        className={`font-mono text-[15px] leading-none ${
                          r.tone === "call" || r.tone === "pos"
                            ? "text-emerald-300"
                            : r.tone === "put" || r.tone === "neg"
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
                          {((dist / spot) * 100).toFixed(2)}%
                        </span>
                      )}
                      {inst === "SPX" && spxRatio ? (
                        <span className="font-mono text-[11px] text-primary" title="SPX level ÷ calibrated SPX/SPY ratio">
                          ≈ SPY {(r.level / spxRatio).toFixed(2)}
                        </span>
                      ) : null}
                      {r.value && (
                        <span className="ml-auto font-mono text-[11px] text-muted-foreground">{r.value}</span>
                      )}
                    </>
                  )}
                </button>
                {open && r.detail && (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 bg-secondary/30 px-3 py-2 font-mono text-[11px] text-muted-foreground sm:grid-cols-4">
                    <span>Strike {fmtLevel(r.detail.strike, inst)}</span>
                    <span className="text-emerald-300">Call GEX +${formatGEX(r.detail.callGEX)}</span>
                    <span className="text-rose-300">Put GEX -${formatGEX(Math.abs(r.detail.putGEX))}</span>
                    <span className={r.detail.netGEX >= 0 ? "text-emerald-300" : "text-rose-300"}>
                      Net GEX {r.detail.netGEX >= 0 ? "+" : "-"}${formatGEX(Math.abs(r.detail.netGEX))}
                    </span>
                    <span>Call OI {r.detail.callOI.toLocaleString()}</span>
                    <span>Put OI {r.detail.putOI.toLocaleString()}</span>
                    <span>Exp {data?.expiration}</span>
                    <span>Snapshot {snapTs ? fmtCTTime(snapTs, true) : "—"}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-1 font-mono text-[10px] text-muted-foreground">
        <span>Spot {spot != null ? spot.toFixed(2) : "—"}</span>
        <span>Exp {data?.expiration ?? "—"}</span>
        <span>Window ±{(WINDOW_PCT * 100).toFixed(0)}%</span>
        <span>Updated {snapTs ? fmtCTTime(snapTs, true) : "—"}</span>
        <button
          onClick={() => setDetails((d) => !d)}
          className="ml-auto rounded-md border border-border bg-secondary px-2 py-0.5 text-[10px] hover:text-foreground"
        >
          {details ? "Hide details" : "Details"}
        </button>
      </div>

      {details && levels && gex && (
        <div className="space-y-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          <div className="grid gap-x-4 gap-y-0.5 font-mono sm:grid-cols-2">
            <span>Instrument: {inst} (chains never combined)</span>
            <span>Feed: {gex.quality.feed}</span>
            <span>Strikes loaded: {gex.rows.length}</span>
            <span>Strikes in window: {inWindow.length}</span>
            <span>
              Strike range: {levels.minStrike ?? "—"} – {levels.maxStrike ?? "—"}
            </span>
            <span>Gamma source: {gex.quality.overall} ({Math.round(gex.quality.realPct * 100)}% real)</span>
            <span>Total net GEX: ${formatGEX(gex.totalGEX)}</span>
            <span>Provider timestamp: {data?.providerTimestamp ? fmtCTTime(data.providerTimestamp, true) : "—"}</span>
            <span>Fetched: {data?.localFetchTimestamp ? fmtCTTime(data.localFetchTimestamp, true) : "—"}</span>
            <span>Cached: {data?.cached ? `yes (${data.cachedAt ? fmtCTTime(data.cachedAt, true) : "—"})` : "no"}</span>
          </div>
          {quality.reasons.length > 0 && (
            <ul className="list-disc pl-4 text-amber-300">
              {quality.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          <div className="space-y-1">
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
                  <th className="pr-2">Call OI</th>
                  <th className="pr-2">Put OI</th>
                  <th className="pr-2">Call GEX</th>
                  <th className="pr-2">Put GEX</th>
                  <th>Net GEX</th>
                </tr>
              </thead>
              <tbody>
                {[...inWindow]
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

function dataQuality(
  data: OptionsData | null,
  gex: ReturnType<typeof computeGEX> | null,
  inWindowCount: number,
  snapTs: string | null,
): { level: "HIGH" | "MEDIUM" | "LOW"; reasons: string[] } {
  const reasons: string[] = [];
  if (!data || !gex) return { level: "LOW", reasons: ["No chain data loaded."] };

  let score = 0;
  if (gex.quality.oiProxy) {
    reasons.push("Open interest is synthesized from premium (feed returned no OI).");
    score += 2;
  }
  if (gex.quality.realPct < 0.5) {
    reasons.push("Gamma is mostly calculated rather than provided by the feed.");
    score += 1;
  }
  if (inWindowCount < 10) {
    reasons.push(`Only ${inWindowCount} strikes inside the ±3% window — limited chain depth.`);
    score += 2;
  }
  if (gex.rows.length < 40) {
    reasons.push(`Chain depth is limited (${gex.rows.length} strikes loaded).`);
    score += 1;
  }
  const ageMin = snapTs ? (Date.now() - new Date(snapTs).getTime()) / 60_000 : null;
  if (ageMin == null) {
    reasons.push("No snapshot timestamp reported by the feed.");
    score += 1;
  } else if (ageMin > 30) {
    reasons.push(`Chain snapshot is ${Math.round(ageMin)} minutes old.`);
    score += 2;
  } else if (ageMin > 15) {
    reasons.push(`Chain snapshot is ${Math.round(ageMin)} minutes old.`);
    score += 1;
  }
  return { level: score >= 3 ? "LOW" : score >= 1 ? "MEDIUM" : "HIGH", reasons };
}
