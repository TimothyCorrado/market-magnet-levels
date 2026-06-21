import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { fetchSnapshotHealth, fetchSnapshotAudit } from "@/lib/snapshot-health.functions";
import { fetchDbStats } from "@/routes/diagnostics";
import {
  fetchProjectMemory,
  fetchChangeLog,
} from "@/lib/ai-review.functions";
import { attemptSnapshotRecovery } from "@/lib/snapshot-recovery.functions";
import {
  computeSystemHealth,
  confidenceLabelFor,
  type SystemHealth,
} from "@/lib/system-health";
import { fmtCTRelative } from "@/lib/format-ct";

type KnownFeature = { feature: string; description: string; category: string; version: string };

function useTcc(): any | null {
  const [tcc, setTcc] = useState<any | null>(
    typeof window !== "undefined" ? (window as any).__marketWallsTCC ?? null : null,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const id = setInterval(() => {
      const t = (window as any).__marketWallsTCC;
      if (t) setTcc(t);
    }, 2000);
    return () => clearInterval(id);
  }, []);
  return tcc;
}

const TIER_TONE: Record<string, string> = {
  Excellent: "text-emerald-500 border-emerald-500/40 bg-emerald-500/10",
  Healthy:   "text-emerald-500 border-emerald-500/30 bg-emerald-500/5",
  Warning:   "text-amber-500 border-amber-500/40 bg-amber-500/10",
  Critical:  "text-red-500 border-red-500/40 bg-red-500/10",
};

function Bar({ score }: { score: number }) {
  const color =
    score >= 75 ? "bg-emerald-500" : score >= 50 ? "bg-amber-500" : "bg-red-500";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded bg-muted">
      <div
        className={`h-full ${color} transition-all`}
        style={{ width: `${Math.max(2, Math.min(100, score))}%` }}
      />
    </div>
  );
}

export function SystemHealthCard({ knownFeatures }: { knownFeatures: KnownFeature[] }) {
  const tcc = useTcc();
  const getHealth = useServerFn(fetchSnapshotHealth);
  const getAudit = useServerFn(fetchSnapshotAudit);
  const getStats = useServerFn(fetchDbStats);
  const getMemory = useServerFn(fetchProjectMemory);
  const getLog = useServerFn(fetchChangeLog);
  const runRecovery = useServerFn(attemptSnapshotRecovery);

  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [recoveryMsg, setRecoveryMsg] = useState<string | null>(null);

  async function refresh() {
    const [spyHealth, audit, dbStats, memory, changeLog] = await Promise.all([
      getHealth({ data: { ticker: "SPY" } }).catch(() => null),
      getAudit({ data: { ticker: "SPY", days: 5 } }).catch(() => null),
      getStats().catch(() => null),
      getMemory().catch(() => null),
      getLog().catch(() => [] as any[]),
    ]);
    const nowMs = Date.now();
    const futureTimestamps = (changeLog ?? []).filter((e: any) => {
      const t = new Date(e.created_at).getTime();
      return isFinite(t) && t > nowMs + 60_000;
    }).length;
    const h = computeSystemHealth({
      spyHealth,
      audit,
      dbStats,
      changeLog,
      knownFeatures,
      roadmap: memory?.roadmap ?? null,
      tcc,
      visibleFeatures: knownFeatures.length,
      futureTimestamps,
    });
    setHealth(h);
    setLoadedAt(new Date().toISOString());
    if (typeof window !== "undefined") {
      (window as any).__marketWallsHealth = h;
    }
    // Self-healing v2 (2.7.0): standard recovery at <80%, aggressive at <50%.
    const cov = h.autoStatus.snapshotCoveragePct;
    if (cov < 80) {
      const mode = cov < 50 ? "aggressive" : "standard";
      runRecovery({ data: { ticker: "SPY", mode } })
        .then((res) => {
          if (res.recovered) {
            setRecoveryMsg(`✓ Auto-recovered missing snapshot (${mode} mode, ${res.ageMinutes ?? "?"} min gap)`);
          } else if (res.attempted) {
            setRecoveryMsg(`⚠ Recovery attempt failed (${mode} mode, ${res.reason})`);
          }
        })
        .catch(() => {});
    }
  }

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 5 * 60 * 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!health) {
    return (
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-bold tracking-tight">🩺 SYSTEM HEALTH</h2>
        <p className="mt-2 text-xs text-muted-foreground">Computing…</p>
      </section>
    );
  }

  const a = health.autoStatus;
  const m = health.maturity;

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold tracking-tight">🩺 SYSTEM HEALTH</h2>
        <span
          className={`rounded border px-2 py-0.5 text-[11px] font-mono ${TIER_TONE[health.tier]}`}
        >
          {health.overall}/100 · {health.tier}
        </span>
      </div>

      <div className="space-y-2">
        {health.pillars.map((p) => (
          <div key={p.key} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-medium">{p.label}</span>
              <span className="font-mono text-muted-foreground">
                {p.score} · {p.tier}
              </span>
            </div>
            <Bar score={p.score} />
            <div className="text-[10px] text-muted-foreground">{p.detail}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 grid gap-1.5 rounded-md border border-border/60 bg-background/40 p-2 text-[11px]">
        <div className="font-semibold text-xs">Auto-Maintenance Status</div>
        <div className="flex justify-between"><span className="text-muted-foreground">Change log missing</span><span className="font-mono">{a.changeLogMissing === 0 ? "✓ none" : `⚠ ${a.changeLogMissing}`}</span></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Roadmap stale</span><span className="font-mono">{a.roadmapStale === 0 ? "✓ none" : `⚠ ${a.roadmapStale}`}</span></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Snapshot coverage today</span><span className="font-mono">{a.snapshotCoveragePct}%</span></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Snapshot recovery rate (5d)</span><span className="font-mono">{a.snapshotRecoveryRatePct}%</span></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Outcomes</span><span className="font-mono">{a.outcomesProgress.current} / {a.outcomesProgress.target} ({a.outcomesProgress.pct}%)</span></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Estimated confidence</span><span className="font-mono">{confidenceLabelFor(a.outcomesProgress.current)}</span></div>
        <div className="flex justify-between"><span className="text-muted-foreground">Days until useful sample</span><span className="font-mono">~{a.estimatedDaysUntilUsefulSample} trading days</span></div>
        {recoveryMsg && <div className="pt-1 text-amber-500">{recoveryMsg}</div>}
      </div>

      <div className="mt-3 rounded-md border border-border/60 bg-background/40 p-2">
        <div className="mb-1 flex items-baseline justify-between text-xs">
          <span className="font-semibold">Project Maturity</span>
          <span className="font-mono text-muted-foreground">{m.overall}%</span>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          <div className="flex justify-between"><span className="text-muted-foreground">Architecture</span><span className="font-mono">{m.architecture}%</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Data Collection</span><span className="font-mono">{m.dataCollection}%</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Historical Validation</span><span className="font-mono">{m.historicalValidation}%</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Confidence Calibration</span><span className="font-mono">{m.confidenceCalibration}%</span></div>
        </div>
        <div className="mt-1.5 text-[10px] text-muted-foreground">
          {m.historicalValidation < 25
            ? "Next priority: collect more outcomes (validation < 25%)."
            : m.dataCollection < 75
              ? "Next priority: improve snapshot coverage."
              : m.confidenceCalibration < 60
                ? "Next priority: calibrate confidence (more outcomes / cleaner futures data)."
                : "All pillars healthy — focus on new features."}
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
        <span>Last refresh: {loadedAt ? fmtCTRelative(loadedAt) : "—"}</span>
        <button onClick={refresh} className="rounded border border-border px-2 py-0.5 hover:bg-muted">
          Refresh
        </button>
      </div>
    </section>
  );
}
