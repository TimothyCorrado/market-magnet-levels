// Calls vs Puts by Expiration — compact per-expiration OI + intraday change
// breakdown. Aggregates snapshot data by expiration; does NOT infer bullish
// or bearish from raw call/put totals alone.

import { useMemo, useState } from "react";
import type { ChainSnapshotRow } from "@/lib/positioning.functions";
import { ComparisonTimestamps } from "@/components/DataAge";
import { fmtCTFull, fmtCTTime } from "@/lib/format-ct";


type Props = {
  spyToday: ChainSnapshotRow[];
  spyPrior: ChainSnapshotRow[];
  spxToday: ChainSnapshotRow[];
  spxPrior: ChainSnapshotRow[];
  spySpot: number | null;
  spxSpot: number | null;
  latestCapturedAt?: string | null;
  priorCapturedAt?: string | null;
};

type ExpFilter = "nearest" | "weekly" | "monthly" | "all";

type ExpAgg = {
  symbol: string;
  expiration: string;
  currentCallOI: number;
  currentPutOI: number;
  intradayCallChange: number;
  intradayPutChange: number;
  spot: number | null;
  currentSnapshotAt: string | null;
  previousSnapshotAt: string | null;
};


function classifyExpiration(exp: string): "0dte" | "weekly" | "monthly" {
  const [y, m, d] = exp.split("-").map(Number);
  if (!y || !m || !d) return "weekly";
  const expDate = new Date(Date.UTC(y, m - 1, d));
  const now = new Date();
  const dte = Math.round(
    (expDate.getTime() -
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) /
      86_400_000,
  );
  if (dte <= 0) return "0dte";
  if (d >= 15 && d <= 21 && expDate.getUTCDay() === 5) return "monthly";
  return "weekly";
}

function aggregate(
  today: ChainSnapshotRow[],
  prior: ChainSnapshotRow[],
): ExpAgg[] {
  const priorKey = new Map<string, ChainSnapshotRow>();
  for (const p of prior) priorKey.set(`${p.symbol}|${p.expiration}`, p);

  // Use one snapshot timestamp per symbol (max captured_at across that
  // symbol's rows) so every expiration card for a symbol reports the same
  // snapshot time.
  const maxTsBySym = (rows: ChainSnapshotRow[]) => {
    const m = new Map<string, string>();
    for (const r of rows) {
      const ts = r.captured_at ?? null;
      if (!ts) continue;
      const cur = m.get(r.symbol);
      if (!cur || ts > cur) m.set(r.symbol, ts);
    }
    return m;
  };
  const todayTs = maxTsBySym(today);
  const priorTs = maxTsBySym(prior);

  const out: ExpAgg[] = [];
  for (const t of today) {
    const p = priorKey.get(`${t.symbol}|${t.expiration}`);
    let cco = 0,
      cpo = 0,
      pco = 0,
      ppo = 0;
    for (const s of t.strikes ?? []) {
      cco += s.co ?? 0;
      cpo += s.po ?? 0;
    }
    for (const s of p?.strikes ?? []) {
      pco += s.co ?? 0;
      ppo += s.po ?? 0;
    }
    out.push({
      symbol: t.symbol,
      expiration: t.expiration,
      currentCallOI: cco,
      currentPutOI: cpo,
      intradayCallChange: cco - pco,
      intradayPutChange: cpo - ppo,
      spot: t.spot,
      currentSnapshotAt: todayTs.get(t.symbol) ?? t.captured_at ?? null,
      previousSnapshotAt: p ? priorTs.get(p.symbol) ?? p.captured_at ?? null : null,
    });
  }
  return out;
}


function fmtK(n: number): string {
  const abs = Math.abs(n);
  if (abs < 1000) return `${Math.round(n)}`;
  if (abs < 1e6) return `${(n / 1e3).toFixed(1)}K`;
  return `${(n / 1e6).toFixed(2)}M`;
}

function fmtSignedK(n: number): string {
  if (!isFinite(n) || n === 0) return "0";
  const s = fmtK(Math.abs(n));
  return `${n > 0 ? "+" : "−"}${s}`;
}

// Concentration labels — describe WHERE OI sits. Not directional.
// Colors follow the option-type convention: Calls = green, Puts = red.
function currentBalanceLabel(callShare: number): {
  label: string;
  tone: string;
} {
  if (callShare >= 0.65)
    return { label: "Strongly Call-Heavy", tone: "text-emerald-300" };
  if (callShare >= 0.55) return { label: "Call-Heavy", tone: "text-emerald-200" };
  if (callShare > 0.45) return { label: "Balanced", tone: "text-muted-foreground" };
  if (callShare > 0.35) return { label: "Put-Heavy", tone: "text-rose-200" };
  return { label: "Strongly Put-Heavy", tone: "text-rose-300" };
}

// Intraday flow labels — describe WHAT changed today. Not directional.
function intradayFlowLabel(dc: number, dp: number): {
  label: string;
  tone: string;
} {
  const adc = Math.abs(dc);
  const adp = Math.abs(dp);
  const total = adc + adp;
  if (total < 500) return { label: "Low Activity", tone: "text-muted-foreground" };
  const sameSignPos = dc > 0 && dp > 0;
  const sameSignNeg = dc < 0 && dp < 0;
  if (dc > 0 && dp < 0 && adc >= 500 && adp >= 500)
    return { label: "Calls Added Dominant", tone: "text-emerald-300" };
  if (dc < 0 && dp > 0 && adc >= 500 && adp >= 500)
    return { label: "Puts Added Dominant", tone: "text-rose-300" };
  if (sameSignPos) {
    if (adc >= adp * 1.3)
      return { label: "Calls Added Dominant", tone: "text-emerald-300" };
    if (adp >= adc * 1.3)
      return { label: "Puts Added Dominant", tone: "text-rose-300" };
    return { label: "Mixed", tone: "text-muted-foreground" };
  }
  if (sameSignNeg) {
    if (adc >= adp * 1.3)
      return { label: "Calls Removed Dominant", tone: "text-emerald-300" };
    if (adp >= adc * 1.3)
      return { label: "Puts Removed Dominant", tone: "text-rose-300" };
    return { label: "Mixed", tone: "text-muted-foreground" };
  }
  if (dc > 0 && dp === 0)
    return { label: "Calls Added Dominant", tone: "text-emerald-300" };
  if (dp > 0 && dc === 0)
    return { label: "Puts Added Dominant", tone: "text-rose-300" };
  if (dc < 0 && dp === 0)
    return { label: "Calls Removed Dominant", tone: "text-emerald-300" };
  if (dp < 0 && dp === 0)
    return { label: "Puts Removed Dominant", tone: "text-rose-300" };
  return { label: "Mixed", tone: "text-muted-foreground" };
}

// Model Interpretation — describes the SHAPE of positioning, never claims
// directional expectation. "Bullish"/"Bearish" wording is reserved for the
// Positioning Bias engine and is not used here.
function modelRead(a: ExpAgg): { label: string; tone: string } {
  const total = a.currentCallOI + a.currentPutOI;
  const callShare = total > 0 ? a.currentCallOI / total : 0.5;
  const dc = a.intradayCallChange;
  const dp = a.intradayPutChange;
  const adc = Math.abs(dc);
  const adp = Math.abs(dp);
  const flowTotal = adc + adp;

  // Low activity → concentration only informs a soft read.
  if (flowTotal < 500) {
    if (callShare >= 0.6) return { label: "Call-heavy concentration", tone: "text-emerald-300" };
    if (callShare <= 0.4) return { label: "Put-heavy concentration", tone: "text-rose-300" };
    return { label: "Neutral positioning", tone: "text-muted-foreground" };
  }

  // Opposite-direction flow
  if (dc > 0 && dp < 0 && adc >= 500 && adp >= 500)
    return { label: "Upside exposure increasing", tone: "text-emerald-300" };
  if (dc < 0 && dp > 0 && adc >= 500 && adp >= 500)
    return { label: "Downside protection increasing", tone: "text-rose-300" };

  // Both removed
  if (dc < 0 && dp < 0 && flowTotal >= 1000)
    return { label: "Positioning reduced", tone: "text-muted-foreground" };

  // Both added
  if (dc > 0 && dp > 0) {
    if (adc >= adp * 1.5 && adc >= 1000) {
      const strong = callShare >= 0.55;
      return {
        label: strong ? "Aggressive upside positioning" : "Upside exposure increasing",
        tone: "text-emerald-300",
      };
    }
    if (adp >= adc * 1.5 && adp >= 1000) {
      const strong = callShare <= 0.45;
      return {
        label: strong ? "Defensive positioning" : "Downside protection increasing",
        tone: "text-rose-300",
      };
    }
    return { label: "Balanced positioning", tone: "text-muted-foreground" };
  }

  // Only one side moved meaningfully
  if (dc > 0 && adc >= 1000)
    return { label: "Upside exposure increasing", tone: "text-emerald-300" };
  if (dp > 0 && adp >= 1000)
    return { label: "Downside protection increasing", tone: "text-rose-300" };
  if (dc < 0 && adc >= 1000)
    return { label: "Positioning reduced", tone: "text-muted-foreground" };
  if (dp < 0 && adp >= 1000)
    return { label: "Positioning reduced", tone: "text-muted-foreground" };

  return { label: "Mixed positioning", tone: "text-muted-foreground" };
}

function confidenceLabel(a: ExpAgg): string {
  const flow = Math.abs(a.intradayCallChange) + Math.abs(a.intradayPutChange);
  const total = a.currentCallOI + a.currentPutOI;
  if (total < 5000 || flow < 500) return "Low";
  if (flow >= 20000 && total >= 50000) return "High";
  return "Medium";
}

function ShareBars({
  callVal,
  putVal,
  label,
}: {
  callVal: number;
  putVal: number;
  label: string;
}) {
  const total = callVal + putVal;
  const callPct = total > 0 ? (callVal / total) * 100 : 50;
  const putPct = 100 - callPct;
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
        <span>{label}</span>
        <span className="font-mono">
          C {callPct.toFixed(0)}% · P {putPct.toFixed(0)}%
        </span>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded bg-secondary">
        <div className="bg-emerald-500/70" style={{ width: `${callPct}%` }} />
        <div className="bg-rose-500/70" style={{ width: `${putPct}%` }} />
      </div>
    </div>
  );
}

export function ExpirationBreakdown({
  spyToday,
  spyPrior,
  spxToday,
  spxPrior,
  latestCapturedAt,
  priorCapturedAt,
}: Props) {
  const [filter, setFilter] = useState<ExpFilter>("nearest");

  const rowsAll = useMemo<ExpAgg[]>(
    () => [...aggregate(spyToday, spyPrior), ...aggregate(spxToday, spxPrior)],
    [spyToday, spyPrior, spxToday, spxPrior],
  );

  const rows = useMemo<ExpAgg[]>(() => {
    if (filter === "all") return [...rowsAll].sort((a, b) => a.expiration.localeCompare(b.expiration));
    if (filter === "nearest") {
      const bySym = new Map<string, string>();
      for (const r of rowsAll) {
        const cur = bySym.get(r.symbol);
        if (!cur || r.expiration < cur) bySym.set(r.symbol, r.expiration);
      }
      return rowsAll
        .filter((r) => bySym.get(r.symbol) === r.expiration)
        .sort((a, b) => a.symbol.localeCompare(b.symbol));
    }
    return rowsAll
      .filter((r) => classifyExpiration(r.expiration) === filter)
      .sort((a, b) => a.expiration.localeCompare(b.expiration));
  }, [rowsAll, filter]);

  // Aggregate summary across all rows currently shown.
  const summary = useMemo(() => {
    const s = rows.reduce(
      (acc, r) => {
        acc.callOI += r.currentCallOI;
        acc.putOI += r.currentPutOI;
        acc.dCall += r.intradayCallChange;
        acc.dPut += r.intradayPutChange;
        return acc;
      },
      { callOI: 0, putOI: 0, dCall: 0, dPut: 0 },
    );
    const total = s.callOI + s.putOI;
    const callShare = total > 0 ? s.callOI / total : 0.5;
    const flowTotal = Math.abs(s.dCall) + Math.abs(s.dPut);
    const dCallShare = flowTotal > 0 ? Math.abs(s.dCall) / flowTotal : 0.5;

    const largestConcentration = rows
      .slice()
      .sort((a, b) => b.currentCallOI + b.currentPutOI - (a.currentCallOI + a.currentPutOI))[0];
    const largestChange = rows
      .slice()
      .sort(
        (a, b) =>
          Math.max(Math.abs(b.intradayCallChange), Math.abs(b.intradayPutChange)) -
          Math.max(Math.abs(a.intradayCallChange), Math.abs(a.intradayPutChange)),
      )[0];

    return { ...s, callShare, dCallShare, largestConcentration, largestChange };
  }, [rows]);

  const nearestExp = useMemo(() => {
    if (rowsAll.length === 0) return null;
    return rowsAll.reduce(
      (min, r) => (r.expiration < min ? r.expiration : min),
      rowsAll[0].expiration,
    );
  }, [rowsAll]);

  if (rowsAll.length === 0) return null;

  const summaryModel = modelRead({
    symbol: "ALL",
    expiration: "",
    currentCallOI: summary.callOI,
    currentPutOI: summary.putOI,
    intradayCallChange: summary.dCall,
    intradayPutChange: summary.dPut,
    spot: null,
    currentSnapshotAt: null,
    previousSnapshotAt: null,
  });

  const summaryBalance = currentBalanceLabel(summary.callShare);

  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-1.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold leading-tight">
            Calls vs Puts by Expiration
            <span
              className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full border border-border text-[9px] font-bold text-muted-foreground"
              title="Call/Put concentration describes where current open interest is located. It does not by itself indicate bullish or bearish expectations. Directional interpretation depends on strike location, additions versus removals, expiration, and the Positioning Bias model."
              aria-label="About concentration labels"
            >
              i
            </span>
          </h3>
          <p className="text-[10px] text-muted-foreground">
            Concentration = where OI sits. Intraday flow = what changed today.
            Neither implies direction on its own — see the Positioning Bias card for
            Bullish/Bearish classification.
          </p>
          <div
            className="flex flex-wrap items-center gap-2 text-[10px]"
            title="Colors in this section identify option type only. They do not imply bullish or bearish market direction. Directional interpretation is provided by the Positioning Bias model."
          >
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" aria-hidden />
              Calls
            </span>
            <span className="inline-flex items-center gap-1 text-rose-300">
              <span className="inline-block h-2 w-2 rounded-full bg-rose-500" aria-hidden />
              Puts
            </span>
            <span className="text-muted-foreground">— option type only, not direction</span>
          </div>
          {(latestCapturedAt || priorCapturedAt) && (
            <ComparisonTimestamps priorIso={priorCapturedAt} latestIso={latestCapturedAt} />
          )}

        </div>
        <div className="flex overflow-hidden rounded-md border border-border text-[10px]">
          {(["nearest", "weekly", "monthly", "all"] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-1.5 py-0.5 capitalize transition ${
                filter === f
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {f === "all" ? "All Exps" : f}
            </button>
          ))}
        </div>
      </div>

      {/* Aggregate summary card */}
      <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-primary">
            Positioning Summary — All Selected Expirations
          </span>
          <span className={`rounded border border-border px-1.5 py-0.5 text-[10px] font-semibold ${summaryModel.tone}`}>
            Model Interpretation: {summaryModel.label}
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span>Current OI</span>
              <span>
                <span className="text-emerald-300">C {fmtK(summary.callOI)}</span>
                <span className="text-muted-foreground"> · </span>
                <span className="text-rose-300">P {fmtK(summary.putOI)}</span>
              </span>
            </div>
            <ShareBars
              callVal={summary.callOI}
              putVal={summary.putOI}
              label={`Concentration: ${summaryBalance.label}`}
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span>Intraday Change</span>
              <span>
                <span className="text-emerald-300">ΔC {fmtSignedK(summary.dCall)}</span>
                <span className="text-muted-foreground"> · </span>
                <span className="text-rose-300">ΔP {fmtSignedK(summary.dPut)}</span>
              </span>
            </div>
            <ShareBars
              callVal={Math.abs(summary.dCall)}
              putVal={Math.abs(summary.dPut)}
              label={`Intraday flow share (|Δ|)`}
            />
          </div>
        </div>
        <div className="grid gap-1 text-[10px] text-muted-foreground sm:grid-cols-2">
          {summary.largestConcentration && (
            <div>
              Largest concentration:{" "}
              <span className="font-mono text-foreground">
                {summary.largestConcentration.symbol} {summary.largestConcentration.expiration}
              </span>
            </div>
          )}
          {summary.largestChange && (
            <div>
              Largest intraday change:{" "}
              <span className="font-mono text-foreground">
                {summary.largestChange.symbol} {summary.largestChange.expiration}{" "}
                {Math.abs(summary.largestChange.intradayPutChange) >
                Math.abs(summary.largestChange.intradayCallChange)
                  ? `puts ${fmtSignedK(summary.largestChange.intradayPutChange)}`
                  : `calls ${fmtSignedK(summary.largestChange.intradayCallChange)}`}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Compact table (desktop) */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-[11px]">
          <thead className="text-left text-[10px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-1.5 py-0.5">Sym</th>
              <th className="px-1.5 py-0.5">Expiration</th>
              <th className="px-1.5 py-0.5 text-right">Call OI</th>
              <th className="px-1.5 py-0.5 text-right">Put OI</th>
              <th className="px-1.5 py-0.5 text-right">Call %</th>
              <th className="px-1.5 py-0.5 text-right">Put %</th>
              <th className="px-1.5 py-0.5 text-right">Δ Calls</th>
              <th className="px-1.5 py-0.5 text-right">Δ Puts</th>
              <th className="px-1.5 py-0.5">Concentration</th>
              <th className="px-1.5 py-0.5">Intraday Flow</th>
              <th className="px-1.5 py-0.5">Model Interpretation</th>
              <th className="px-1.5 py-0.5">Conf</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const total = r.currentCallOI + r.currentPutOI;
              const callShare = total > 0 ? r.currentCallOI / total : 0.5;
              const bal = currentBalanceLabel(callShare);
              const flow = intradayFlowLabel(r.intradayCallChange, r.intradayPutChange);
              const model = modelRead(r);
              const highlight =
                filter === "nearest" && r.expiration === nearestExp
                  ? "bg-primary/5 border-l-2 border-primary"
                  : "";
              return (
                <tr
                  key={`${r.symbol}-${r.expiration}`}
                  className={`border-t border-border/40 font-mono ${highlight}`}
                >
                  <td className="px-1.5 py-0.5 font-semibold">{r.symbol}</td>
                  <td
                    className="px-1.5 py-0.5 whitespace-nowrap"
                    title={[
                      `Expiration: ${r.expiration}`,
                      `Previous snapshot: ${fmtCTFull(r.previousSnapshotAt)}`,
                      `Current snapshot: ${fmtCTFull(r.currentSnapshotAt)}`,
                    ].join("\n")}
                  >
                    {r.expiration}
                    {r.currentSnapshotAt && (
                      <span className="ml-1 text-[9px] text-muted-foreground">
                        🕒 {fmtCTTime(r.currentSnapshotAt)}
                      </span>
                    )}
                  </td>

                  <td className="px-1.5 py-0.5 text-right text-emerald-300">{fmtK(r.currentCallOI)}</td>
                  <td className="px-1.5 py-0.5 text-right text-rose-300">{fmtK(r.currentPutOI)}</td>
                  <td className="px-1.5 py-0.5 text-right text-emerald-300">{(callShare * 100).toFixed(0)}%</td>
                  <td className="px-1.5 py-0.5 text-right text-rose-300">
                    {((1 - callShare) * 100).toFixed(0)}%
                  </td>
                  <td
                    className={`px-1.5 py-0.5 text-right ${
                      r.intradayCallChange !== 0 ? "text-emerald-300" : ""
                    }`}
                  >
                    {fmtSignedK(r.intradayCallChange)}
                  </td>
                  <td
                    className={`px-1.5 py-0.5 text-right ${
                      r.intradayPutChange !== 0 ? "text-rose-300" : ""
                    }`}
                  >
                    {fmtSignedK(r.intradayPutChange)}
                  </td>
                  <td className={`px-1.5 py-0.5 ${bal.tone}`}>{bal.label}</td>
                  <td className={`px-1.5 py-0.5 ${flow.tone}`}>{flow.label}</td>
                  <td className={`px-1.5 py-0.5 ${model.tone}`}>{model.label}</td>
                  <td className="px-1.5 py-0.5 text-muted-foreground">
                    {confidenceLabel(r)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile: stacked cards */}
      <div className="space-y-1.5 md:hidden">
        {rows.map((r) => {
          const total = r.currentCallOI + r.currentPutOI;
          const callShare = total > 0 ? r.currentCallOI / total : 0.5;
          const bal = currentBalanceLabel(callShare);
          const flow = intradayFlowLabel(r.intradayCallChange, r.intradayPutChange);
          const model = modelRead(r);
          return (
            <div
              key={`${r.symbol}-${r.expiration}`}
              className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 space-y-1"
            >
              <div className="flex items-center justify-between text-[11px]">
                <div className="min-w-0">
                  <div className="font-semibold">
                    {r.symbol} · <span className="font-mono">{r.expiration}</span>
                  </div>
                  {r.currentSnapshotAt && (
                    <div className="text-[10px] text-muted-foreground font-mono">
                      Snapshot: {fmtCTTime(r.currentSnapshotAt)}
                      {r.previousSnapshotAt && (
                        <> · Prev: {fmtCTTime(r.previousSnapshotAt)}</>
                      )}
                    </div>
                  )}
                </div>
                <span className={`rounded border border-border px-1.5 py-0.5 text-[10px] ${model.tone}`}>
                  {model.label}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
                <div>
                  <div className="text-muted-foreground">Current OI</div>
                  <div>
                    <span className="text-emerald-300">C {fmtK(r.currentCallOI)}</span>
                    <span className="text-muted-foreground"> · </span>
                    <span className="text-rose-300">P {fmtK(r.currentPutOI)}</span>
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Intraday Δ</div>
                  <div>
                    <span className="text-emerald-300">C {fmtSignedK(r.intradayCallChange)}</span>
                    <span className="text-muted-foreground"> · </span>
                    <span className="text-rose-300">P {fmtSignedK(r.intradayPutChange)}</span>
                  </div>
                </div>
              </div>
              <ShareBars callVal={r.currentCallOI} putVal={r.currentPutOI} label="Concentration" />
              <ShareBars
                callVal={Math.abs(r.intradayCallChange)}
                putVal={Math.abs(r.intradayPutChange)}
                label="Intraday flow (|Δ|)"
              />
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className={bal.tone}>Concentration: {bal.label}</span>
                <span className={flow.tone}>Flow: {flow.label}</span>
                <span className="text-muted-foreground">Conf: {confidenceLabel(r)}</span>
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[10px] text-muted-foreground">
        Call and put totals describe positioning concentration. Directional
        interpretation also depends on strike location, additions versus removals,
        distance from spot, and expiration.
      </p>
    </section>
  );
}
