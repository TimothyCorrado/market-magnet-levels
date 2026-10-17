import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { forceSnapshotNow, fetchSnapshotHealth, type SnapshotHealth } from "@/lib/snapshot-health.functions";

export const Route = createFileRoute("/dev")({
  head: () => ({ meta: [
    { title: "Snapshot Controls — Net GEX Monitor" },
    { name: "description", content: "Snapshot collection controls and market-data health." },
    { property: "og:title", content: "Snapshot Controls — Net GEX Monitor" },
    { property: "og:description", content: "Snapshot collection controls and market-data health." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: DevPage,
});

const TICKERS = ["SPY", "QQQ", "SPX", "NVDA", "AAPL", "MSFT", "AMZN", "META", "TSLA"];

function DevPage() {
  const [ticker, setTicker] = useState("SPY");
  const [busy, setBusy] = useState<string | null>(null);
  const force = useServerFn(forceSnapshotNow);

  const healthQ = useQuery({
    queryKey: ["snapshot-health", ticker],
    queryFn: () => fetchSnapshotHealth({ data: { ticker } }),
    refetchInterval: 30_000,
  });
  const h = healthQ.data as SnapshotHealth | undefined;

  const doForce = async () => {
    setBusy("force");
    try {
      const r = await force({ data: { ticker } });
      toast.success(`Snapshot saved · bucket ${(r as { bucket_ts: string }).bucket_ts}`);
      healthQ.refetch();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  };

  const doBackfill = async () => {
    // Best-effort: capture a fresh snapshot for the current 5-min bucket.
    // Historic gaps cannot be filled because options chains are not retroactive.
    await doForce();
    toast.info("Only the current bucket can be backfilled — historic option chains aren't retroactive.");
  };

  const doRebuildIndex = () => {
    healthQ.refetch();
    toast.success("Snapshot health index refreshed.");
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Developer Settings</h1>
          <p className="text-xs text-muted-foreground">
            Advanced controls for snapshot collection. The system runs automatically — these tools are
            for diagnostics and recovery only.
          </p>
        </div>
        <Link to="/" className="text-xs text-primary hover:underline">← Back to app</Link>
      </div>

      <div className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">Snapshot Controls</h2>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground">Ticker</label>
          <select
            value={ticker}
            onChange={(e) => setTicker(e.target.value)}
            className="rounded border border-border bg-background px-2 py-1 font-mono text-xs"
          >
            {TICKERS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          <button
            onClick={doForce}
            disabled={busy === "force"}
            className="rounded border border-border bg-muted px-3 py-2 text-xs hover:bg-muted/70 disabled:opacity-50"
          >
            {busy === "force" ? "Working…" : "Force Snapshot Now"}
          </button>
          <button
            onClick={doBackfill}
            disabled={busy !== null}
            className="rounded border border-border bg-muted px-3 py-2 text-xs hover:bg-muted/70 disabled:opacity-50"
          >
            Backfill Missing Blocks
          </button>
          <button
            onClick={doRebuildIndex}
            className="rounded border border-border bg-muted px-3 py-2 text-xs hover:bg-muted/70"
          >
            Rebuild Snapshot Index
          </button>
        </div>

        <div className="mt-4 rounded border border-yellow-500/30 bg-yellow-500/5 p-3 text-[11px] text-yellow-600">
          ⚠️ Pause Snapshot Collection is intentionally restricted. Historical coverage is required for
          setup grading, wall migration, and probability calculations. To disable, unschedule the backend
          cron job directly in the database.
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">Current Health · {ticker}</h2>
        {h ? (
          <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
            <Stat label="Status" value={h.status} />
            <Stat label="Today" value={`${h.todayCount} / ${h.expectedToday} (${h.todayCoveragePct.toFixed(1)}%)`} />
            <Stat label="Last 5d" value={`${h.last5Days.coveragePct.toFixed(1)}%`} />
            <Stat label="Last snapshot" value={h.lastSnapshotMinutesAgo != null ? `${h.lastSnapshotMinutesAgo} min ago` : "—"} />
            <Stat label="Consecutive missing" value={String(h.consecutiveMissing)} />
            <Stat label="Missing blocks today" value={String(h.missingBlocks.length)} />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">Loading…</p>
        )}
      </div>

      <div className="text-center text-xs">
        <Link to="/snapshot-audit" className="text-primary hover:underline">Open Snapshot Audit →</Link>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase text-muted-foreground">{label}</div>
      <div className="font-mono">{value}</div>
    </div>
  );
}
