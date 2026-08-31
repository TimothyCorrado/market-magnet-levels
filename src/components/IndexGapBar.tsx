// ⚡ Index Gap / Live Index Estimate
// Compact top strip: live SPY anchor → estimated XSP / SPX + strike converter.
// Estimates are ratio-driven from a timestamp-synchronized calibration.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchIndexGap, type SyncCalibration } from "@/lib/index-gap.functions";
import {
  ageLabel,
  calibAge,
  convertStrike,
  estimateIndex,
  nearbyStrikes,
} from "@/lib/index-gap";
import { fmtCTTime } from "@/lib/format-ct";
import { SESSION_LABEL, spyBadge, sourceLabel, type SpyPrice } from "@/lib/spy-session";

const EST_TIP =
  "XSP and SPX estimates are calculated from live SPY using the most recent synchronized SPY/index relationship. These values are estimates and are not the official index or settlement values.";
const ITM_TIP =
  "Approximate SPY price at which the selected XSP/SPX strike is estimated to become at-the-money. Actual XSP/SPX index values determine option moneyness and settlement.";

function Cell({
  label,
  value,
  tone,
  title,
}: {
  label: string;
  value: string;
  tone?: string;
  title?: string;
}) {
  return (
    <div className="min-w-[84px]" title={title}>
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`font-mono text-base leading-tight ${tone ?? "text-foreground"}`}>{value}</div>
    </div>
  );
}

function fmtAge(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

export function IndexGapBar({ liveSpy, spy: spySession }: { liveSpy: number | null; spy?: SpyPrice | null }) {
  const fn = useServerFn(fetchIndexGap);
  const q = useQuery({
    queryKey: ["index-gap"],
    queryFn: () => fn(),
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

  const xsp = q.data?.xsp ?? null;
  const spx = q.data?.spx ?? null;
  // Canonical anchor: the shared SPY reference. Never silently substitute a
  // different price than the one the label describes.
  const spy = spySession ? spySession.price : (liveSpy ?? q.data?.spy?.price ?? null);
  const anchorLabel = spySession ? spyBadge(spySession) : "SPY Live";
  const anchorTone = !spySession
    ? "text-emerald-300"
    : spySession.live
      ? "text-emerald-300"
      : spySession.source === "UNAVAILABLE"
        ? "text-rose-300"
        : "text-amber-300";


  const estXsp = estimateIndex(spy, xsp);
  const estSpx = estimateIndex(spy, spx);

  const [open, setOpen] = useState(false);

  const calSrc: SyncCalibration | null = xsp ?? spx;
  const age = calibAge(calSrc?.indexTs);

  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-end gap-x-5 gap-y-2 px-3 py-2">
        <Cell
          label={anchorLabel}
          value={spy != null ? `$${spy.toFixed(2)}` : "Unavailable"}
          tone={anchorTone}
          title={
            spySession
              ? [
                  `Price: ${spySession.price != null ? spySession.price.toFixed(2) : "unavailable"}`,
                  `Source: ${sourceLabel(spySession.source)}`,
                  `Source timestamp: ${spySession.ts ? fmtCTTime(spySession.ts, true) : "—"}`,
                  `SPY trading session: ${SESSION_LABEL[spySession.scheduledSession]}${spySession.overnightSessionOpen ? " — Overnight open" : ""}`,
                  `Actual overnight SPY quote: ${spySession.feed.overnightAvailable ? "available" : "unavailable from current provider"}`,
                  `Regular session reference: ${spySession.regularPrice != null ? spySession.regularPrice.toFixed(2) : "—"}`,
                  `Confidence: ${spySession.confidence}`,
                ].join("\n")
              : "Live SPY reference price"
          }
        />

        <Cell
          label="Est XSP"
          value={estXsp != null ? estXsp.toFixed(2) : "—"}
          tone="text-primary"
          title={EST_TIP}
        />
        <Cell
          label="Est SPX"
          value={estSpx != null ? estSpx.toFixed(0) : "—"}
          tone="text-primary"
          title={EST_TIP}
        />
        <Cell
          label="XSP Gap"
          value={xsp ? `${xsp.gap >= 0 ? "+" : ""}${xsp.gap.toFixed(2)}` : "—"}
          title="Informational only — conversions use the ratio, not this gap."
        />
        <Cell
          label="SPX/10 Gap"
          value={spx ? `${spx.gap >= 0 ? "+" : ""}${spx.gap.toFixed(2)}` : "—"}
          title="Informational only — conversions use the ratio, not this gap."
        />
        <button
          onClick={() => setOpen((o) => !o)}
          className="ml-auto rounded-md border border-border bg-secondary px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {open ? "Hide" : "Strike Converter"}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-1 font-mono text-[10px] text-muted-foreground">
        <span title={spySession ? sourceLabel(spySession.source) : undefined}>
          SPY tape:{" "}
          {spySession
            ? spySession.overnightSessionOpen && !spySession.live
              ? "OVERNIGHT — OPEN"
              : spySession.live
                ? `Live · ${SESSION_LABEL[spySession.session]} session`
                : `${SESSION_LABEL[spySession.scheduledSession]} · no actual SPY print`
            : "Live"}
        </span>
        {spySession && !spySession.isActualSpyPrice && spySession.overnightSessionOpen && (
          <span className="text-amber-300" title={spySession.feed.note}>
            Actual overnight quote: unavailable from current feed
          </span>
        )}
        {spySession?.ts && <span>SPY tick: {fmtCTTime(spySession.ts, true)}</span>}
        {spySession && !spySession.live && spySession.regularPrice != null && (
          <span className="text-amber-300">
            Regular session reference ${spySession.regularPrice.toFixed(2)}
          </span>
        )}

        <span>XSP: {xsp ? "Estimated" : "Unavailable"}</span>
        <span>SPX: {spx ? "Estimated" : "Unavailable"}</span>
        {calSrc ? (
          <>
            <span>Calibrated: {fmtCTTime(calSrc.indexTs)}</span>
            <span
              className={
                age.level === "normal"
                  ? "text-emerald-300"
                  : age.level === "older"
                    ? "text-amber-300"
                    : "text-rose-300"
              }
            >
              {age.ms != null ? `${fmtAge(age.ms)} old · ` : ""}
              {ageLabel(age.level)}
            </span>
            {!calSrc.currentSession && (
              <span className="text-amber-300">Prior-session calibration (lower confidence)</span>
            )}
          </>
        ) : (
          <span className="text-amber-300">Waiting for synchronized index data</span>
        )}
        {q.data?.fetchedAt && <span>Updated: {fmtCTTime(q.data.fetchedAt, true)}</span>}
      </div>

      {open && <Converter liveSpy={spy} xsp={xsp} spx={spx} />}
    </div>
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
  const step = inst === "XSP" ? 1 : 10;
  const est = estimateIndex(liveSpy, cal);

  const conv = useMemo(() => {
    const k = parseFloat(strike);
    if (liveSpy == null || !cal || !isFinite(k)) return null;
    return convertStrike({ liveSpy, cal, strike: k, type });
  }, [liveSpy, cal, strike, type]);

  const near = useMemo(() => {
    if (est == null) return [];
    return nearbyStrikes(est, step, 3);
  }, [est, step]);

  return (
    <div className="space-y-2 border-t border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {(["XSP", "SPX"] as const).map((i) => (
          <button
            key={i}
            onClick={() => setInst(i)}
            className={`rounded-md border px-2 py-0.5 ${inst === i ? "border-primary bg-primary/15 text-primary" : "border-border bg-secondary text-muted-foreground"}`}
          >
            {i}
          </button>
        ))}
        <span className="mx-1 text-muted-foreground">|</span>
        {(["call", "put"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={`rounded-md border px-2 py-0.5 uppercase ${type === t ? "border-primary bg-primary/15 text-primary" : "border-border bg-secondary text-muted-foreground"}`}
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
          {inst} estimation unavailable — waiting for synchronized index data.
        </div>
      )}

      {cal && conv && (
        <div className="flex flex-wrap items-end gap-x-5 gap-y-2 rounded-md border border-border bg-secondary/40 px-3 py-2">
          <Cell
            label="Contract"
            value={`${parseFloat(strike)} ${inst} ${type.toUpperCase()}`}
          />
          <Cell label={`Est ${inst}`} value={conv.estIndex.toFixed(inst === "XSP" ? 2 : 0)} title={EST_TIP} />
          <Cell
            label={conv.itm ? "Estimated ITM" : "Estimated OTM"}
            value={`${conv.itm ? "+" : "-"}${conv.indexDistance.toFixed(inst === "XSP" ? 2 : 1)}`}
            tone={conv.itm ? "text-emerald-300" : "text-rose-300"}
          />
          <div title={ITM_TIP}>
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground">
              SPY ITM ≈
            </div>
            <div className="font-mono text-2xl font-semibold leading-tight text-primary">
              ${conv.spyItmLevel.toFixed(2)}
            </div>
          </div>
          <Cell
            label="Live Distance"
            value={
              conv.itm
                ? "Estimated ITM"
                : `SPY needs ${conv.spyNeeded >= 0 ? "+" : "-"}$${Math.abs(conv.spyNeeded).toFixed(2)}`
            }
            tone={conv.itm ? "text-emerald-300" : "text-foreground"}
          />
        </div>
      )}

      {cal && liveSpy != null && near.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {(["call", "put"] as const).map((t) => (
            <div key={t}>
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">
                {t}s
              </div>
              <div className="space-y-0.5 font-mono text-[11px]">
                {near.map((k) => {
                  const c = convertStrike({ liveSpy, cal, strike: k, type: t });
                  if (!c) return null;
                  return (
                    <div key={`${t}-${k}`} className="flex items-center gap-2">
                      <span className="w-16 text-foreground">{k}</span>
                      <span className={c.itm ? "text-emerald-300" : "text-muted-foreground"}>
                        {c.itm ? "ITM" : "OTM"} ~{c.indexDistance.toFixed(inst === "XSP" ? 2 : 1)}
                      </span>
                      <span className="text-muted-foreground">
                        SPY ≈ ${c.spyItmLevel.toFixed(2)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
