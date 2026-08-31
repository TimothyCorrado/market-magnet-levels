// INDEX GAP / LIVE INDEX CONVERTER
// Live SPY is the anchor. XSP/SPX estimates and strike conversions are always
// driven by a timestamp-synchronized ratio — never by a fixed dollar gap.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchIndexGap, type IndexGapResult, type SyncCalibration } from "@/lib/index-gap.functions";
import { estimateIndex } from "@/lib/index-gap";
import { fmtCTTime } from "@/lib/format-ct";
import { SESSION_LABEL, spyBadge, sourceLabel, type SpyPrice } from "@/lib/spy-session";

const EST_TIP =
  "Estimated from live SPY using the most recent synchronized SPY/index ratio. These are estimates, not official index or settlement values.";

export function useIndexGap() {
  const fn = useServerFn(fetchIndexGap);
  return useQuery<IndexGapResult>({
    queryKey: ["index-gap"],
    queryFn: () => fn(),
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

type CalState = { label: "GOOD" | "OLDER" | "STALE"; ms: number | null; text: string };

function calState(cal: SyncCalibration | null): CalState {
  if (!cal) return { label: "STALE", ms: null, text: "No calibration" };
  const ms = Date.now() - new Date(cal.indexTs).getTime();
  const age = ms < 90 * 60_000 ? `${Math.max(0, Math.round(ms / 60_000))}m` : `${(ms / 3_600_000).toFixed(1)}h`;
  if (!cal.currentSession) return { label: "STALE", ms, text: `prior session, ${age} old` };
  if (ms < 30 * 60_000) return { label: "GOOD", ms, text: age };
  if (ms < 60 * 60_000) return { label: "OLDER", ms, text: `${age} old` };
  return { label: "STALE", ms, text: `${age} old` };
}

const calTone = (l: CalState["label"]) =>
  l === "GOOD" ? "text-emerald-300" : l === "OLDER" ? "text-amber-300" : "text-rose-300";

function Cell({ label, value, tone, title }: { label: string; value: string; tone?: string; title?: string }) {
  return (
    <div className="min-w-[80px]" title={title}>
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-mono text-base leading-tight ${tone ?? "text-foreground"}`}>{value}</div>
    </div>
  );
}

export function IndexGapBar({
  liveSpy,
  spy: spySession,
  gap,
}: {
  liveSpy: number | null;
  spy?: SpyPrice | null;
  gap: ReturnType<typeof useIndexGap>;
}) {
  const xsp = gap.data?.xsp ?? null;
  const spx = gap.data?.spx ?? null;
  const spyPrice = spySession ? spySession.price : (liveSpy ?? gap.data?.spy?.price ?? null);
  const anchorLabel = spySession ? spyBadge(spySession) : "SPY Live";
  const anchorTone = !spySession
    ? "text-emerald-300"
    : spySession.live
      ? "text-emerald-300"
      : spySession.source === "UNAVAILABLE"
        ? "text-rose-300"
        : "text-amber-300";

  const estXsp = estimateIndex(spyPrice, xsp);
  const estSpx = estimateIndex(spyPrice, spx);
  const cal = calState(xsp ?? spx);

  return (
    <section className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-2 px-3 py-2">
        <Cell
          label={anchorLabel}
          value={spyPrice != null ? `$${spyPrice.toFixed(2)}` : "Unavailable"}
          tone={anchorTone}
          title={
            spySession
              ? [
                  `Source: ${sourceLabel(spySession.source)}`,
                  `Source timestamp: ${spySession.ts ? fmtCTTime(spySession.ts, true) : "—"}`,
                  `SPY session: ${SESSION_LABEL[spySession.scheduledSession]}`,
                  `Confidence: ${spySession.confidence}`,
                ].join("\n")
              : "Live SPY reference price"
          }
        />
        <Cell label="Est XSP" value={estXsp != null ? estXsp.toFixed(2) : "—"} tone="text-primary" title={EST_TIP} />
        <Cell label="Est SPX" value={estSpx != null ? estSpx.toFixed(1) : "—"} tone="text-primary" title={EST_TIP} />
        <Cell
          label="Calibration"
          value={`${cal.label}${cal.label === "STALE" && !xsp && !spx ? "" : ` — ${cal.text}`}`}
          tone={calTone(cal.label)}
          title="Age of the synchronized SPY↔index quote pair used for the ratio. 0–30m GOOD, 30–60m OLDER, older or prior session STALE."
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-1 font-mono text-[10px] text-muted-foreground">
        <span>SPY tick {spySession?.ts ? fmtCTTime(spySession.ts, true) : "—"}</span>
        {spySession && !spySession.live && <span className="text-amber-300">SPY not live — delayed reference</span>}
        <span>XSP ratio {xsp ? xsp.ratio.toFixed(5) : "—"}</span>
        <span>SPX ratio {spx ? spx.ratio.toFixed(5) : "—"}</span>
        <span title="Informational only — conversions use the ratio.">
          XSP−SPY {xsp ? `${xsp.gap >= 0 ? "+" : ""}${xsp.gap.toFixed(2)}` : "—"}
        </span>
        <span title="Informational only — conversions use the ratio.">
          SPX/10−SPY {spx ? `${spx.gap >= 0 ? "+" : ""}${spx.gap.toFixed(2)}` : "—"}
        </span>
        {(xsp ?? spx) && <span>Calibrated {fmtCTTime((xsp ?? spx)!.indexTs, true)}</span>}
      </div>

      <Converter liveSpy={spyPrice} xsp={xsp} spx={spx} />
    </section>
  );
}

function Converter({
  liveSpy,
  xsp,
  spx,
}: {
  liveSpy: number | null;
  xsp: SyncCalibration | null;
  spx: SyncCalibration | null;
}) {
  const [inst, setInst] = useState<"XSP" | "SPX">("XSP");
  const [type, setType] = useState<"call" | "put">("call");
  const [strike, setStrike] = useState("");

  const cal = inst === "XSP" ? xsp : spx;

  const out = useMemo(() => {
    const k = parseFloat(strike);
    if (liveSpy == null || !cal || !isFinite(k) || cal.ratio <= 0) return null;
    const spyLevel = k / cal.ratio;
    const dist = spyLevel - liveSpy;
    return { spyLevel, dist, distPct: (dist / liveSpy) * 100 };
  }, [liveSpy, cal, strike]);

  return (
    <div className="space-y-2 border-t border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-[9px] uppercase tracking-wider text-muted-foreground">Strike Converter</span>
        {(["XSP", "SPX"] as const).map((i) => (
          <button
            key={i}
            onClick={() => setInst(i)}
            className={`rounded-md border px-2 py-0.5 ${
              inst === i ? "border-primary bg-primary/15 text-primary" : "border-border bg-secondary text-muted-foreground"
            }`}
          >
            {i}
          </button>
        ))}
        {(["call", "put"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={`rounded-md border px-2 py-0.5 uppercase ${
              type === t ? "border-primary bg-primary/15 text-primary" : "border-border bg-secondary text-muted-foreground"
            }`}
          >
            {t}
          </button>
        ))}
        <input
          value={strike}
          onChange={(e) => setStrike(e.target.value)}
          inputMode="decimal"
          placeholder="Strike"
          className="w-24 rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-foreground outline-none focus:border-primary"
        />
      </div>

      {!cal && (
        <div className="text-[11px] text-amber-300">
          {inst} conversion unavailable — waiting for synchronized index data.
        </div>
      )}

      {cal && out && (
        <div className="flex flex-wrap items-end gap-x-5 gap-y-2 rounded-md border border-border bg-secondary/40 px-3 py-2">
          <div>
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Approx SPY Level</div>
            <div className="font-mono text-2xl font-semibold leading-tight text-primary">
              ${out.spyLevel.toFixed(2)}
            </div>
          </div>
          <Cell label="Live SPY" value={liveSpy != null ? liveSpy.toFixed(2) : "—"} />
          <Cell
            label="Distance"
            value={`${out.dist >= 0 ? "+" : ""}${out.dist.toFixed(2)} / ${out.dist >= 0 ? "+" : ""}${out.distPct.toFixed(2)}%`}
          />
          <div className="text-[10px] text-muted-foreground">
            {type === "call"
              ? "Approx ITM when SPY is above this level."
              : "Approx ITM when SPY is below this level."}
          </div>
        </div>
      )}
    </div>
  );
}
