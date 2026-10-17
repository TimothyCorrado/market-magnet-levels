import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchSnapshotAudit, type AuditDay } from "@/lib/snapshot-health.functions";

export const Route = createFileRoute("/snapshot-audit")({
  head: () => ({ meta: [
    { title: "Snapshot Audit — Net GEX Monitor" },
    { name: "description", content: "Review daily snapshot coverage and collection history." },
    { property: "og:title", content: "Snapshot Audit — Net GEX Monitor" },
    { property: "og:description", content: "Review daily snapshot coverage and collection history." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: AuditPage,
});

const TICKERS = ["SPY", "QQQ", "SPX", "NVDA", "AAPL", "MSFT", "AMZN", "META", "TSLA"];

function AuditPage() {
  const [ticker, setTicker] = useState("SPY");
  const [days, setDays] = useState(14);

  const q = useQuery({
    queryKey: ["snapshot-audit", ticker, days],
    queryFn: () => fetchSnapshotAudit({ data: { ticker, days } }),
    staleTime: 60_000,
  });

  const rows = (q.data?.days ?? []) as AuditDay[];
  const totalExp = rows.reduce((a, b) => a + b.expected, 0);
  const totalAct = rows.reduce((a, b) => a + b.actual, 0);
  const overall = totalExp === 0 ? 0 : (totalAct / totalExp) * 100;

  const healthBadge = (h: AuditDay["health"], isHoliday?: boolean) => {
    if (isHoliday)
      return <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Holiday</span>;
    const map: Record<AuditDay["health"], string> = {
      healthy: "border-bull/40 bg-bull/15 text-bull",
      delayed: "border-yellow-500/40 bg-yellow-500/15 text-yellow-500",
      missing: "border-bear/40 bg-bear/15 text-bear",
      "off-hours": "border-border bg-muted text-muted-foreground",
    };
    const label = h === "healthy" ? "Healthy" : h === "delayed" ? "Delayed" : h === "missing" ? "Missing Data" : "Off-hours";
    return <span className={`rounded border px-1.5 py-0.5 text-[10px] ${map[h]}`}>{label}</span>;
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Snapshot Audit</h1>
          <p className="text-xs text-muted-foreground">
            Per-day historical coverage. Validate dataset quality before relying on setup grades and
            probability calculations.
          </p>
        </div>
        <Link to="/" className="text-xs text-primary hover:underline">← Back to app</Link>
      </div>

      <div className="rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs text-muted-foreground">Ticker</label>
          <select
            value={ticker}
            onChange={(e) => setTicker(e.target.value)}
            className="rounded border border-border bg-background px-2 py-1 font-mono text-xs"
          >
            {TICKERS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <label className="text-xs text-muted-foreground">Days</label>
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded border border-border bg-background px-2 py-1 font-mono text-xs"
          >
            {[7, 14, 30, 60].map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <div className="ml-auto font-mono text-xs">
            Overall: <span className={overall >= 95 ? "text-bull" : overall >= 80 ? "text-yellow-500" : "text-bear"}>
              {overall.toFixed(1)}%
            </span>{" "}
            <span className="text-muted-foreground">({totalAct} / {totalExp})</span>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <table className="w-full text-xs">
          <thead className="bg-muted text-[10px] uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left">Date</th>
              <th className="px-3 py-2 text-right">Expected</th>
              <th className="px-3 py-2 text-right">Actual</th>
              <th className="px-3 py-2 text-right">Coverage</th>
              <th className="px-3 py-2 text-left">Health</th>
            </tr>
          </thead>
          <tbody>
            {q.isLoading && (
              <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
            )}
            {!q.isLoading && rows.length === 0 && (
              <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">No data.</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.date} className="border-t border-border">
                <td className="px-3 py-2 font-mono">{r.date}</td>
                <td className="px-3 py-2 text-right font-mono">{r.expected}</td>
                <td className="px-3 py-2 text-right font-mono">{r.actual}</td>
                <td className={`px-3 py-2 text-right font-mono ${
                  r.expected === 0 ? "text-muted-foreground"
                    : r.coveragePct >= 95 ? "text-bull"
                    : r.coveragePct >= 80 ? "text-yellow-500"
                    : "text-bear"
                }`}>
                  {r.expected === 0 ? "—" : `${r.coveragePct.toFixed(1)}%`}
                </td>
                <td className="px-3 py-2">{healthBadge(r.health, r.isHoliday)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
