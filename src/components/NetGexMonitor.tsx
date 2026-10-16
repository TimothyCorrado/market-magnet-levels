// SIMPLE STRIKE-LEVEL NET GEX MONITOR.
//
// Consumes the canonical weighted strike table from aggregateIntraday() — the
// same netGEX values the rest of the app uses. The table, active-level list and
// threshold alerts all read that one output; there is no second calculation.

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { fetchIntradayChain, type IntradayChain } from "@/lib/intraday-chain.functions";
import { formatGEX, isFlooredIV } from "@/lib/gex-engine";
import { aggregateIntraday, dteFromIso, MAX_DTE } from "@/lib/intraday-walls";
import { fmtCTDate, fmtCTTime } from "@/lib/format-ct";
import { Switch } from "@/components/ui/switch";
import { PhonePush } from "@/components/PhonePush";
import { BiasMeter } from "@/components/BiasMeter";

type Inst = "SPY" | "SPX";
type SortKey = "abs" | "net" | "strike";
type State = "POS" | "NORMAL" | "NEG";
type Event = { t: string; strike: number; kind: "entered" | "exited"; side: "+" | "-"; net: number };

const STALE_MS = 15 * 60_000;
const REFRESH_MS = 20_000;

const fmtNet = (n: number) => `${n >= 0 ? "+" : "-"}$${formatGEX(Math.abs(n))}`;
const stateOf = (n: number, th: number): State => (n > th ? "POS" : n < -th ? "NEG" : "NORMAL");

export function NetGexMonitor({ spyAnchor }: { spyAnchor: number | null }) {
  const [inst, setInst] = useState<Inst>("SPY");
  const [sort, setSort] = useState<SortKey>("abs");
  const [alertsOn, setAlertsOn] = useState(false);
  const [manualM, setManualM] = useState(100);
  const [autoOn, setAutoOn] = useState(true);
  const [history, setHistory] = useState<Event[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const chainFn = useServerFn(fetchIntradayChain);

  // Load persisted threshold + today's history (reset each CT trading day).
  const histKey = `netgex-history:${inst}:${fmtCTDate(new Date(now))}`;
  useEffect(() => {
    const t = Number(localStorage.getItem("netgex-threshold-m"));
    if (t > 0) setManualM(t);
    setAutoOn(localStorage.getItem("netgex-auto-threshold") !== "false");
  }, []);
  useEffect(() => {
    try {
      setHistory(JSON.parse(localStorage.getItem(histKey) ?? "[]"));
    } catch {
      setHistory([]);
    }
  }, [histKey]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  const base = useQuery<IntradayChain>({
    queryKey: ["intraday-chain", inst, "nearest"],
    queryFn: () => chainFn({ data: { inst } }),
    refetchInterval: REFRESH_MS,
    staleTime: 10_000,
    retry: 1,
  });
  const targets = useMemo(
    () =>
      (base.data?.expirations ?? []).filter((e) => {
        const d = dteFromIso(e);
        return d >= 0 && d <= MAX_DTE && e !== base.data?.expiration;
      }),
    [base.data],
  );
  const extra = useQueries({
    queries: targets.map((e) => ({
      queryKey: ["intraday-chain", inst, e],
      queryFn: () => chainFn({ data: { inst, expiration: e } }),
      refetchInterval: REFRESH_MS,
      staleTime: 10_000,
      retry: 1,
    })),
  });
  const extraKey = extra.map((q) => `${(q.data as IntradayChain | undefined)?.expiration}:${q.dataUpdatedAt}`).join(",");
  const chains = useMemo(() => {
    const list: IntradayChain[] = [];
    if (base.data) list.push(base.data);
    for (const q of extra) if (q.data) list.push(q.data as IntradayChain);
    const seen = new Set<string>();
    return list.filter((c) => (seen.has(c.expiration) ? false : (seen.add(c.expiration), true)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base.data, base.dataUpdatedAt, extraKey]);

  const spot = inst === "SPY" ? (spyAnchor ?? base.data?.spot ?? null) : (base.data?.spot ?? null);

  // Premarket estimate detection: Yahoo reports IV ≈ 0 overnight, so gamma is
  // floored (see getSafeIV). Flag it when the nearest chain's ATM strike has
  // both sides in the broken IV range.
  const premarketEst = useMemo(() => {
    if (inst !== "SPY" || !base.data || !spot) return false;
    const atm = [...base.data.strikes].sort(
      (a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot),
    )[0];
    if (!atm) return false;
    return isFlooredIV(atm.callIV) && isFlooredIV(atm.putIV);
  }, [inst, base.data, spot]);
  const agg = useMemo(() => (chains.length && spot ? aggregateIntraday({ chains, spot }) : null), [chains, spot]);

  // Canonical rows — only strikes with valid OI exist here (missing ≠ zero).
  const rows = agg?.inWindow ?? [];
  const lastUpdated = agg?.marketAsOf ?? (base.dataUpdatedAt ? new Date(base.dataUpdatedAt).toISOString() : null);
  const stale =
    !agg || base.isError || !lastUpdated || now - new Date(lastUpdated).getTime() > STALE_MS;

  const maxAbsM = rows.reduce((m, r) => (Number.isFinite(r.netGEX) ? Math.max(m, Math.abs(r.netGEX) / 1e6) : m), 0);
  const thresholdM = autoOn
    ? maxAbsM > 0
      ? Math.min(500, Math.max(25, Math.round(maxAbsM * 0.6)))
      : manualM
    : manualM;
  const toggleAuto = (v: boolean) => {
    setAutoOn(v);
    localStorage.setItem("netgex-auto-threshold", v ? "true" : "false");
  };
  const th = thresholdM * 1e6;
  const sorted = useMemo(() => {
    const r = [...rows];
    if (sort === "abs") r.sort((a, b) => Math.abs(b.netGEX) - Math.abs(a.netGEX));
    else if (sort === "net") r.sort((a, b) => b.netGEX - a.netGEX);
    else r.sort((a, b) => a.strike - b.strike);
    return r;
  }, [rows, sort]);
  const pos = rows.filter((r) => r.netGEX > th).sort((a, b) => b.netGEX - a.netGEX);
  const neg = rows.filter((r) => r.netGEX < -th).sort((a, b) => a.netGEX - b.netGEX);

  // ── State-based alerting. A baseline is taken (no alerts) whenever monitoring
  // starts, resumes after stale data, or the instrument/threshold changes.
  const states = useRef<Map<number, State> | null>(null);
  useEffect(() => {
    states.current = null;
  }, [inst, thresholdM, alertsOn]);
  useEffect(() => {
    if (!alertsOn || stale || !agg) {
      states.current = null;
      return;
    }
    const prev = states.current;
    const next = new Map(prev ?? []);
    const events: Event[] = [];
    for (const r of agg.inWindow) {
      const s = stateOf(r.netGEX, th);
      const p = prev?.get(r.strike);
      if (prev && p && p !== s) {
        const t = new Date().toISOString();
        if (p === "POS") events.push({ t, strike: r.strike, kind: "exited", side: "+", net: r.netGEX });
        if (p === "NEG") events.push({ t, strike: r.strike, kind: "exited", side: "-", net: r.netGEX });
        if (s === "POS") events.push({ t, strike: r.strike, kind: "entered", side: "+", net: r.netGEX });
        if (s === "NEG") events.push({ t, strike: r.strike, kind: "entered", side: "-", net: r.netGEX });
      }
      next.set(r.strike, s); // strikes absent this tick keep their last known state
    }
    states.current = next;
    if (!events.length) return;
    setHistory((h) => {
      const all = [...events, ...h];
      localStorage.setItem(histKey, JSON.stringify(all));
      return all;
    });
    for (const e of events) {
      const line = alertText(e, thresholdM);
      toast(`NET GEX ALERT`, { description: `${line}\nCurrent Net GEX: ${fmtNet(e.net)}`, duration: 15_000 });
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          new Notification("NET GEX ALERT", { body: `${line}\nCurrent Net GEX: ${fmtNet(e.net)}`, tag: `${e.strike}-${e.t}` });
        } catch {
          /* some mobile browsers only allow service-worker notifications */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agg, stale, alertsOn, th]);

  const toggleAlerts = async (v: boolean) => {
    setAlertsOn(v);
    if (v && typeof Notification !== "undefined" && Notification.permission === "default") {
      try {
        await Notification.requestPermission();
      } catch {
        /* ignore */
      }
    }
  };
  const notifPerm = typeof Notification === "undefined" ? "unsupported" : Notification.permission;

  return (
    <section className="space-y-3 rounded-md border border-border bg-card p-3 font-mono text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex overflow-hidden rounded border border-border">
          {(["SPY", "SPX"] as Inst[]).map((i) => (
            <button
              key={i}
              onClick={() => setInst(i)}
              className={`px-3 py-1 text-[11px] font-semibold ${inst === i ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            >
              {i}
            </button>
          ))}
        </div>
        <div className="text-[11px] text-muted-foreground">
          LAST UPDATED: <span className="text-foreground">{lastUpdated ? fmtCTTime(lastUpdated, true) : "—"}</span>
          {premarketEst && <span className="ml-2 text-amber-400">Premarket est.</span>}
        </div>
      </div>

      {stale && (
        <div className="rounded border border-destructive/50 bg-destructive/10 px-2 py-1.5 text-[11px] font-semibold text-destructive">
          {base.isLoading ? "Loading market data…" : "STALE DATA — ALERT MONITORING PAUSED"}
        </div>
      )}

      {/* Alerts control */}
      <div className="space-y-1.5 rounded border border-border px-2 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[12px] font-semibold">
            <Switch checked={alertsOn} onCheckedChange={toggleAlerts} />
            <span>{alertsOn ? "ON" : "OFF"}</span>
            <span className="text-muted-foreground">±${thresholdM}M NET GEX ALERTS</span>
          </label>
          <PhonePush inst={inst} thresholdM={thresholdM} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <label className="flex items-center gap-1">
            <Switch checked={autoOn} onCheckedChange={toggleAuto} />
            <span className="font-semibold text-foreground">AUTO {autoOn ? "ON" : "OFF"}</span>
          </label>
          <label className="flex items-center gap-1">
            Net GEX Alert Threshold: $
            <input
              type="number"
              min={1}
              step={10}
              value={thresholdM}
              disabled={autoOn}
              onChange={(e) => {
                const v = Math.max(1, Number(e.target.value) || 100);
                setManualM(v);
                localStorage.setItem("netgex-threshold-m", String(v));
              }}
              className="w-16 rounded border border-border bg-background px-1 py-0.5 text-foreground disabled:opacity-50"
            />
            M
          </label>
          {autoOn && (
            <span className="text-[10px]">
              {maxAbsM > 0 ? `AUTO: max $${maxAbsM.toFixed(1)}M × 0.6` : "AUTO: awaiting data"}
            </span>
          )}
        </div>
        {alertsOn && (
          <p className="text-[10px] leading-snug text-muted-foreground">
            Monitoring runs only while this page is open. Alerts will not fire when the app or browser is closed.
            {notifPerm !== "granted" && " Browser notifications are not enabled — in-app alerts only."}
          </p>
        )}
      </div>

      <BiasMeter rows={rows} thresholdM={thresholdM} spot={spot} inst={inst} />

      {/* Active extreme levels */}
      <div>
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Active ±${thresholdM}M Levels
        </div>
        {!pos.length && !neg.length ? (
          <p className="text-[11px] text-muted-foreground">No strikes currently exceed ±${thresholdM}M Net GEX.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-[10px] text-muted-foreground">POSITIVE</div>
              {pos.map((r) => (
                <div key={r.strike} className="flex justify-between text-emerald-400">
                  <span>{r.strike}</span>
                  <span>{fmtNet(r.netGEX)}</span>
                </div>
              ))}
              {!pos.length && <div className="text-muted-foreground">—</div>}
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">NEGATIVE</div>
              {neg.map((r) => (
                <div key={r.strike} className="flex justify-between text-rose-400">
                  <span>{r.strike}</span>
                  <span>{fmtNet(r.netGEX)}</span>
                </div>
              ))}
              {!neg.length && <div className="text-muted-foreground">—</div>}
            </div>
          </div>
        )}
      </div>

      {/* Main table */}
      <div>
        <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground">
          Sort:
          {([["abs", "|Net GEX|"], ["net", "Net GEX"], ["strike", "Strike"]] as [SortKey, string][]).map(([k, l]) => (
            <button
              key={k}
              onClick={() => setSort(k)}
              className={`rounded px-1.5 py-0.5 ${sort === k ? "bg-secondary text-foreground" : ""}`}
            >
              {l}
            </button>
          ))}
        </div>
        <table className="w-full">
          <thead className="text-[10px] uppercase text-muted-foreground">
            <tr>
              <th className="py-1 text-left">Strike</th>
              <th className="text-right">Net GEX</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.strike} className="border-t border-border/50">
                <td className="py-1">{r.strike}</td>
                <td className={`text-right ${r.netGEX >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{fmtNet(r.netGEX)}</td>
              </tr>
            ))}
            {!sorted.length && (
              <tr>
                <td colSpan={2} className="py-2 text-center text-muted-foreground">
                  {base.isLoading ? "Loading…" : "No strike data available."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Threshold history */}
      <div>
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Threshold History (today)
        </div>
        {!history.length ? (
          <p className="text-[11px] text-muted-foreground">No threshold events yet today.</p>
        ) : (
          history.map((e, i) => (
            <div key={i} className="grid grid-cols-[auto_1fr_auto] gap-2 text-[11px]">
              <span className="text-muted-foreground">{fmtCTTime(e.t, true).replace(" CT", "")}</span>
              <span>
                {e.strike} {e.kind} {e.side}${thresholdM}M
              </span>
              <span className={e.net >= 0 ? "text-emerald-400" : "text-rose-400"}>{fmtNet(e.net)}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function alertText(e: Event, m: number): string {
  if (e.side === "+") return e.kind === "entered" ? `${e.strike} crossed ABOVE +$${m}M` : `${e.strike} dropped BELOW +$${m}M`;
  return e.kind === "entered" ? `${e.strike} crossed BELOW -$${m}M` : `${e.strike} moved BACK ABOVE -$${m}M`;
}
