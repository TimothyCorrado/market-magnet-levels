// PROBABLE INSTITUTIONAL SPREAD STRUCTURES — additive section only.
import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchSpreadChain, type SpreadChain } from "@/lib/spread-chain.functions";
import { analyzeSpreads, type Conf, type Leg, type Structure } from "@/lib/spread-detect";
import { dteFromIso, MAX_DTE } from "@/lib/intraday-walls";
import { formatGEX } from "@/lib/gex-engine";
import { useIndexGap } from "@/components/IndexGapBar";
import { estimateIndex } from "@/lib/index-gap";
import { interpretSpreads, type Boundary, type Expectation } from "@/lib/spread-expectation";
import { recordBoundary, type BoundarySample } from "@/lib/spread-boundary-history";
import { Button } from "@/components/ui/button";
import { fmtCTTime } from "@/lib/format-ct";

type Inst = "SPY" | "SPX";

const confCls = (c: Conf) =>
  c === "HIGH"
    ? "border-emerald-500/40 text-emerald-300"
    : c === "MEDIUM"
      ? "border-amber-500/40 text-amber-300"
      : "border-border text-muted-foreground";

const fmtExp = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};

export function SpreadStructures({ spyAnchor }: { spyAnchor: number | null }) {
  const [inst, setInst] = useState<Inst>("SPY");
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<BoundarySample[]>([]);
  const gap = useIndexGap();
  const fn = useServerFn(fetchSpreadChain);

  const base = useQuery<SpreadChain>({
    queryKey: ["spread-chain", inst, "nearest"],
    queryFn: () => fn({ data: { inst } }),
    refetchInterval: 180_000,
    staleTime: 90_000,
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
      queryKey: ["spread-chain", inst, e],
      queryFn: () => fn({ data: { inst, expiration: e } }),
      refetchInterval: 180_000,
      staleTime: 90_000,
      retry: 1,
    })),
  });
  const extraKey = extra.map((q) => (q.data as SpreadChain | undefined)?.asOf ?? "").join(",");
  const chains = useMemo(() => {
    const l: SpreadChain[] = [];
    if (base.data) l.push(base.data);
    for (const q of extra) if (q.data) l.push(q.data as SpreadChain);
    const seen = new Set<string>();
    return l.filter((c) => (seen.has(c.expiration) ? false : (seen.add(c.expiration), true)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base.data, extraKey]);

  const spot = inst === "SPY" ? (spyAnchor ?? base.data?.spot ?? null) : (base.data?.spot ?? null);
  const a = useMemo(() => (chains.length && spot ? analyzeSpreads(chains, spot, inst) : null), [chains, spot, inst]);
  const k = (n: number) => (inst === "SPX" ? n.toFixed(0) : String(n));
  const range = a?.upside && a?.downside ? `${k(a.downside.strike)}–${k(a.upside.strike)}` : null;
  const expectation = useMemo(() => a && spot ? interpretSpreads(a, chains, spot) : null, [a, chains, spot]);
  const xsp = estimateIndex(spyAnchor, gap.data?.xsp ?? null);
  const asOf = chains.map((ch) => ch.asOf).filter(Boolean).sort().at(-1);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  useEffect(() => {
    if (!expectation || !asOf) { setHistory([]); return; }
    setHistory(recordBoundary(inst, date, { ts: asOf, down: expectation.downside?.strike ?? null, up: expectation.upside?.strike ?? null }));
  }, [expectation, asOf, inst, date]);

  return (
    <section className="rounded-lg border border-border bg-card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-foreground">
          Probable Institutional Spread Structures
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
        <span className="rounded border border-border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
          Inference · 0–{MAX_DTE} DTE
        </span>
      </header>

      {base.isError && (
        <div className="px-3 py-3 text-[12px] text-rose-300">{inst} option chain unavailable.</div>
      )}
      {base.isLoading && <div className="px-3 py-3 text-[12px] text-muted-foreground">Scanning {inst} chains…</div>}

      {a && spot && (
        <>
          {expectation && <ExpectationMap e={expectation} spot={spot} inst={inst} spy={spyAnchor} xsp={xsp} k={k} chains={chains} history={history} />}
          <div className="space-y-0.5 border-b border-border px-3 py-2 font-mono text-[11px]">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Likely Institutional Boundaries
            </div>
            <Line label="Upside boundary" v={a.upside ? `${k(a.upside.strike)}${a.upside.count > 1 ? ` (${a.upside.count} structures)` : ""}` : "None detected"} cls="text-emerald-300" />
            <Line label="Downside boundary" v={a.downside ? `${k(a.downside.strike)}${a.downside.count > 1 ? ` (${a.downside.count} structures)` : ""}` : "None detected"} cls="text-rose-300" />
            <Line label="Likely range" v={range ?? "—"} />
            <Line
              label="Strongest structure"
              v={a.strongest ? `${k(a.strongest.short.strike)}/${k(a.strongest.long.strike)} ${a.strongest.type.replace(" Credit", "")}` : "—"}
            />
            <Line label="Confidence" v={a.strongest?.conf ?? "—"} />
            {a.shift.map((s) => (
              <div key={s} className="text-primary">{s}</div>
            ))}
          </div>

          {!a.hasOIChange && (
            <div className="border-b border-border px-3 py-1.5 text-[11px] text-amber-300">
              No prior-day OI snapshot stored yet — detection uses same-day volume, so confidence is capped at Medium.
            </div>
          )}

          {a.structures.length === 0 ? (
            <div className="px-3 py-3 text-[12px] text-muted-foreground">
              No paired-strike patterns found. Large single-strike walls alone are not treated as spreads.
            </div>
          ) : (
            <div className="divide-y divide-border/60">
              {a.structures.map((s) => (
                <Row key={s.id} s={s} spot={spot} inst={inst} k={k} open={open === s.id} toggle={() => setOpen(open === s.id ? null : s.id)} chain={chains.find((ch) => ch.expiration === s.expiration)} />
              ))}
            </div>
          )}

          <p className="border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground">
            Wall = large single-strike concentration. Probable spread = matched activity at a nearby same-expiration
            strike. Confirmed spread would require trade-direction data, which is not available — nothing here is
            confirmed. Credit is estimated from mid quotes.
          </p>
          {expectation && <ExpectationSummary e={expectation} spot={spot} k={k} />}
        </>
      )}
    </section>
  );
}

function Line({ label, v, cls }: { label: string; v: string; cls?: string }) {
  return (
    <div className="flex gap-2">
      <span className="w-36 shrink-0 text-muted-foreground">{label}</span>
      <span className={cls ?? "text-foreground"}>{v}</span>
    </div>
  );
}

function Row({
  s, spot, inst, k, open, toggle, chain,
}: { s: Structure; spot: number; inst: Inst; k: (n: number) => string; open: boolean; toggle: () => void; chain?: SpreadChain }) {
  const tag = s.side === "P" ? "P" : "C";
  const legs: [string, Structure][] = s.wings ? [["Call wing", s.wings.call], ["Put wing", s.wings.put]] : [["", s]];
  return (
    <div>
      <Button variant="ghost" onClick={toggle} aria-expanded={open} className="flex h-auto w-full flex-wrap items-baseline justify-start gap-x-2 gap-y-0.5 rounded-none px-3 py-1.5 text-left hover:bg-secondary/40">
        <span className={`text-[11px] ${s.side === "C" ? "text-emerald-300" : s.side === "P" ? "text-rose-300" : "text-primary"}`}>{s.type}</span>
        <span className="font-mono text-[12px] text-foreground">
          {s.wings
            ? `${k(s.wings.put.long.strike)}/${k(s.wings.put.short.strike)}P · ${k(s.wings.call.short.strike)}/${k(s.wings.call.long.strike)}C`
            : `${k(s.short.strike)}${tag}/${k(s.long.strike)}${tag}`}
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">{fmtExp(s.expiration)} • {s.dte}DTE</span>
        <span className={`ml-auto rounded border px-1.5 py-0.5 text-[10px] uppercase ${confCls(s.conf)}`}>{s.conf}</span>
      </Button>
      {open && (
        <div className="space-y-1.5 bg-secondary/30 px-3 py-2 font-mono text-[11px] text-muted-foreground">
          <div>Underlying {inst} {spot.toFixed(2)}</div>
          {legs.map(([label, x]) => {
            const d = x.short.strike - spot;
            const t = x.side === "P" ? "P" : "C";
            return (
              <div key={label || "one"} className="space-y-0.5">
                {label && <div className="text-foreground">{label}</div>}
                <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
                  <span>Probable short: <span className="text-foreground">{k(x.short.strike)}{t}</span></span>
                  <span>Probable protective: <span className="text-foreground">{k(x.long.strike)}{t}</span></span>
                  <span>Width: ${x.width}</span>
                  <span>
                    Distance: {d >= 0 ? "+" : ""}{d.toFixed(2)} pts / {d >= 0 ? "+" : ""}{((d / spot) * 100).toFixed(2)}%
                  </span>
                </div>
                <LegLine name={`${k(x.short.strike)}${t}`} l={x.short} prevDate={chain?.prevDate} />
                <LegLine name={`${k(x.long.strike)}${t}`} l={x.long} prevDate={chain?.prevDate} />
                <div>Bid/Ask: unavailable from this chain feed; midpoint/last is not an executable quote.</div>
                <div>Credit and max P/L: unavailable without verified two-sided bid/ask quotes.</div>
              </div>
            );
          })}
          <div>Observed: {chain?.prevDate ? `OI compared with ${chain.prevDate}` : "No prior-day OI snapshot available — confidence capped at Medium."} {chain?.snapshotStored ? "Current daily OI recorded." : "Current OI not recorded."}</div>
          <div>Basis: {s.basis}</div>
          <div className="text-foreground">Why: <span className="text-muted-foreground">{s.why}</span></div>
          <div className="text-foreground">Implication: <span className="text-primary">{s.implication}</span></div>
        </div>
      )}
    </div>
  );
}

function LegLine({ name, l, prevDate }: { name: string; l: Leg; prevDate?: string | null }) {
  return (
    <div className="flex flex-wrap gap-x-3">
      <span className="w-14 text-foreground">{name}</span>
      <span>OI {l.oi == null ? "n/a" : l.oi.toLocaleString()}</span>
      <span>{prevDate ? `Prior (${prevDate})` : "Prior"} {l.oi != null && l.dOI != null ? (l.oi - l.dOI).toLocaleString() : "n/a"}</span>
      <span className={l.dOI == null ? "" : l.dOI >= 0 ? "text-emerald-300" : "text-rose-300"}>
        ΔOI {l.dOI == null ? "n/a" : `${l.dOI >= 0 ? "+" : ""}${l.dOI.toLocaleString()}`}
      </span>
      <span>Δ% {l.dOI != null && l.oi != null && l.oi - l.dOI > 0 ? `${(l.dOI / (l.oi - l.dOI) * 100).toFixed(1)}%` : "n/a"}</span>
      <span>Vol {l.vol.toLocaleString()}</span>
      <span>GEX {l.gex >= 0 ? "+" : "-"}${formatGEX(Math.abs(l.gex))}</span>
    </div>
  );
}
