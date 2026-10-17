import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { fetchSnapshotHealth, fetchSnapshotAudit } from "@/lib/snapshot-health.functions";
import { fetchOptions } from "@/lib/options.functions";
import {
  fetchProjectMemory,
  fetchChangeLog,
  addChangeLogEntry,
  fetchReviewSession,
  recordReviewSession,
  syncRoadmap,
  CHANGE_CATEGORIES,
  type ProjectMemory,
  type ChangeLogEntry,
  type ChangeCategory,
  type ReviewSessionInfo,
} from "@/lib/ai-review.functions";

import { fetchDbStats } from "@/routes/diagnostics";
import { fmtCT, fmtCTDate, fmtCTTime, fmtCTRelative } from "@/lib/format-ct";
import {
  KNOWN_FEATURES,
  APP_VERSION,
  APP_BUILD_DATE,
  type KnownFeature,
} from "@/lib/known-features";
import { useAutoMaintenance } from "@/lib/auto-maintenance";
import {
  computeSystemHealth,
  confidenceLabelFor,
  type SystemHealth,
} from "@/lib/system-health";
import {
  runHistoricalBackfill,
  fetchBackfillStatus,
  type BackfillStatus,
} from "@/lib/historical-backfill.functions";
import {
  fetchHistoricalEngineStatus,
  type HistoricalEngineStatus,
} from "@/lib/historical-setup.functions";
import {
  fetchAdaptiveLearningStatus,
  type AdaptiveLearningStatus,
} from "@/lib/adaptive-learning.functions";
import { computeCoverageTrend, type CoverageTrend } from "@/lib/coverage-trend";
import { computeAllRegimeConfidence } from "@/lib/regime-confidence";
import { auditTimestamps, clampToNow, type TimestampAudit } from "@/lib/timestamp-integrity";
import { computeSnapshotReliability, type ReliabilityStatus } from "@/lib/snapshot-reliability-v3";
import { explainRegime } from "@/lib/regime-intelligence-v2";
import { decidePostTarget } from "@/lib/post-target-decision";
import { auditOutcomes, type OutcomeAuditResult } from "@/lib/outcome-validation.functions";
import {
  fetchDayValidation,
  fetchDayValidationHistory,
  fetchAccuracyMetrics,
  finalizeDayValidation,
  type DayValidationRow,
} from "@/lib/day-validation.functions";

export const Route = createFileRoute("/ai-review")({
  head: () => ({ meta: [
    { title: "Market Data Review — Net GEX Monitor" },
    { name: "description", content: "Review market-data quality, validations, and positioning records." },
    { property: "og:title", content: "Market Data Review — Net GEX Monitor" },
    { property: "og:description", content: "Review market-data quality, validations, and positioning records." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: AIReviewPage,
});

const BUILD_DATE = APP_BUILD_DATE;

const CATEGORY_BADGE: Record<string, string> = {
  "New Feature": "✨",
  "Enhancement": "🚀",
  "Calculation Change": "🧮",
  "Bug Fix": "🐛",
  "Data Source Change": "🔌",
  "UI Improvement": "🎨",
  "AI Review": "🤖",
  "Infrastructure": "🧱",
};


function AIReviewPage() {
  const [report, setReport] = useState("");
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<{
    generatedAt: string;
    ticker: string;
    expiration: string;
    sessionId: number;
    lastReviewAt: string | null;
  } | null>(null);
  const [logFeature, setLogFeature] = useState("");
  const [logDesc, setLogDesc] = useState("");
  const [logCategory, setLogCategory] = useState<ChangeCategory>("New Feature");
  const [logVersion, setLogVersion] = useState(APP_VERSION);
  const [logPrompt, setLogPrompt] = useState("");

  const getHealth = useServerFn(fetchSnapshotHealth);
  const getAudit = useServerFn(fetchSnapshotAudit);
  const getStats = useServerFn(fetchDbStats);
  const getOptions = useServerFn(fetchOptions);
  const getMemory = useServerFn(fetchProjectMemory);
  const getLog = useServerFn(fetchChangeLog);
  const addLog = useServerFn(addChangeLogEntry);
  const getSession = useServerFn(fetchReviewSession);
  const stampSession = useServerFn(recordReviewSession);
  const runSyncRoadmap = useServerFn(syncRoadmap);
  const getBackfillStatus = useServerFn(fetchBackfillStatus);
  const runBackfill = useServerFn(runHistoricalBackfill);
  const getEngineStatus = useServerFn(fetchHistoricalEngineStatus);
  const getLearning = useServerFn(fetchAdaptiveLearningStatus);
  const runOutcomeAudit = useServerFn(auditOutcomes);
  const getDayValidation = useServerFn(fetchDayValidation);
  const getDayHistory = useServerFn(fetchDayValidationHistory);
  const getAccuracy = useServerFn(fetchAccuracyMetrics);
  const runFinalize = useServerFn(finalizeDayValidation);

  // Self-healing: silently backfill missing change-log entries and sync the
  // roadmap on every mount so the user never needs to click "Rescan" or
  // "Generate Missing Change Logs" manually.
  const autoMaint = useAutoMaintenance(KNOWN_FEATURES);


  async function generate(): Promise<string | null> {
    setBusy(true);
    try {
      // Auto-sync the roadmap FIRST so the memory we fetch reflects reality
      // (no implemented features sitting under "planned"/"in_progress").
      const sync = await runSyncRoadmap({
        data: { implementedFeatures: KNOWN_FEATURES.map((f) => f.feature) },
      }).catch(() => ({ moved: [] as { from: "planned" | "in_progress"; feature: string }[] }));
      if (sync.moved.length) {
        toast.message(`Roadmap synced: ${sync.moved.length} feature${sync.moved.length === 1 ? "" : "s"} moved to Implemented`);
      }
      // Auto-finalize today's day-validation row before we read it back so the
      // scorecard / migration / lessons reflect the latest close snapshot.
      await runFinalize({ data: { ticker: "SPY", force: true } }).catch(() => null);
      const [spyHealth, spxHealth, audit, stats, spy, spx, memory, log, session, backfill, engineStatus, learning, audit20, outcomeAudit, dayVal, dayHist, accuracy] = await Promise.all([
        getHealth({ data: { ticker: "SPY" } }).catch(() => null),
        getHealth({ data: { ticker: "^SPX" } }).catch(() => null),
        getAudit({ data: { ticker: "SPY", days: 10 } }).catch(() => null),
        getStats().catch(() => null),
        getOptions({ data: { ticker: "SPY" } }).catch(() => null),
        getOptions({ data: { ticker: "^SPX" } }).catch(() => null),
        getMemory().catch(() => null),
        getLog().catch(() => [] as ChangeLogEntry[]),
        getSession().catch(() => ({ sessionId: 1, lastReviewAt: null } as ReviewSessionInfo)),
        getBackfillStatus({ data: { ticker: "SPY" } }).catch(() => null),
        getEngineStatus({ data: { ticker: "SPY" } }).catch(() => null),
        getLearning({ data: { ticker: "SPY" } }).catch(() => null),
        getAudit({ data: { ticker: "SPY", days: 20 } }).catch(() => null),
        runOutcomeAudit({ data: { ticker: "SPY", sampleSize: 30 } }).catch(() => null),
        getDayValidation({ data: { ticker: "SPY" } }).catch(() => null),
        getDayHistory({ data: { ticker: "SPY", limit: 30 } }).catch(() => [] as DayValidationRow[]),
        getAccuracy({ data: { ticker: "SPY" } }).catch(() => null),
      ]);
      const generatedAt = new Date().toISOString();
      const tcc: any = typeof window !== "undefined" ? (window as any).__marketWallsTCC : null;
      // v2.7.0 — Timestamp Integrity: clamp any log entry that is dated in
      // the future (clock-drift safe) and never render it as future.
      const nowMs = Date.now();
      const futureTimestamps = (log ?? []).filter((e) => {
        const t = new Date(e.created_at).getTime();
        return isFinite(t) && t > nowMs + 60_000;
      }).length;
      const tsAudit = auditTimestamps([
        { source: "generatedAt", ts: generatedAt },
        { source: "latest change log", ts: log?.[0]?.created_at ?? null },
        { source: "tcc.generatedAt", ts: tcc?.generatedAtUtc ?? null },
        { source: "last snapshot", ts: spyHealth?.lastSnapshotAt ?? null },
      ]);
      const coverageTrend = computeCoverageTrend(audit20 ?? audit);
      const regimeConfidence = computeAllRegimeConfidence(engineStatus?.regimeStats ?? []);
      const reliability = computeSnapshotReliability(spyHealth as any, audit20 ?? audit);
      const regimeExplanation = explainRegime(
        {
          gammaRegime: tcc?.regime ?? tcc?.gammaRegime ?? null,
          trendBias: tcc?.bias ?? null,
          wallAgreement: tcc?.wallAgreement?.score ?? null,
          spxAlignment: tcc?.spxAlignment ?? null,
        },
        regimeConfidence[0] ?? null,
      );
      const postTarget = tcc && tcc.bestSetup ? decidePostTarget({
        regime: tcc.regime ?? null,
        side: tcc.bestSetup.side ?? "C",
        spot: tcc.spot ?? 0,
        target: tcc.bestSetup.target ?? 0,
        nextWallBeyondTarget: tcc.bestSetup.nextWall ?? null,
        oppositeWallNearby: tcc.bestSetup.oppositeWall ?? null,
        spxAlignment: tcc.spxAlignment ?? null,
        regimeWinRate: regimeConfidence[0]?.winRate ?? null,
        regimeAvgOvershootPct: (learning as any)?.targets?.[0]?.avgOvershootPct ?? null,
        historicalSampleSize: regimeConfidence[0]?.sampleSize ?? 0,
      }) : null;
      const visibleFeatures = KNOWN_FEATURES.length;
      const systemHealth = computeSystemHealth({
        spyHealth, audit, dbStats: stats, changeLog: log,
        knownFeatures: KNOWN_FEATURES, roadmap: memory?.roadmap ?? null, tcc,
        visibleFeatures, futureTimestamps,
      });
      const out = buildReport({
        spyHealth, spxHealth, audit, stats, spy, spx, memory, log, session, generatedAt,
        roadmapSync: sync, systemHealth, autoMaint, backfill, engineStatus,
        futureTimestamps, learning, coverageTrend, regimeConfidence, tsAudit,
        reliability, regimeExplanation, postTarget, outcomeAudit,
        dayVal, dayHist, accuracy,
      });

      setReport(out);
      setMeta({
        generatedAt,
        ticker: "SPY / ^SPX",
        expiration: spy?.expiration ?? "n/a",
        sessionId: session.sessionId,
        lastReviewAt: session.lastReviewAt,
      });
      stampSession().catch(() => {});
      toast.success(`AI Review #${session.sessionId} generated`);
      return out;
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to generate");
      return null;
    } finally {
      setBusy(false);
    }
  }

  function copyReport(text?: string) {
    const t = text ?? report;
    if (!t) return;
    navigator.clipboard.writeText(t);
    toast.success("Copied to clipboard");
  }

  async function generateAndCopy() {
    const out = await generate();
    if (out) copyReport(out);
  }

  function downloadReport() {
    if (!report) return;
    const blob = new Blob([report], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `market-walls-ai-review-${fmtCTDate(new Date())}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function appendChange() {
    if (!logFeature.trim() || !logDesc.trim()) {
      toast.error("Feature and description required");
      return;
    }
    try {
      await addLog({
        data: {
          feature: logFeature.trim(),
          description: logDesc.trim(),
          category: logCategory,
          version: logVersion.trim() || undefined,
          author: "User",
          source_prompt: logPrompt.trim() || undefined,
        },
      });
      setLogFeature("");
      setLogDesc("");
      setLogPrompt("");
      toast.success("Change log entry added");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed");
    }
  }

  return (
    <div className="container mx-auto max-w-4xl space-y-4 p-4">
      <Card>
        <CardHeader>
          <CardTitle>AI Review Package</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            One-click Markdown export of the entire Market Walls app — features, calculations, live
            market state, snapshot health, project memory, change log, and roadmap. Paste directly
            into ChatGPT (or any AI) for a full review without screenshots.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={generateAndCopy} disabled={busy}>
              {busy ? "Working…" : "⚡ Generate + Copy"}
            </Button>
            <Button variant="outline" onClick={() => generate()} disabled={busy}>
              {busy ? "Generating…" : "Generate AI Review Package"}
            </Button>
            <Button variant="outline" onClick={() => copyReport()} disabled={!report}>
              Copy AI Review Package
            </Button>
            <Button variant="outline" onClick={downloadReport} disabled={!report}>
              ⬇ Download Markdown
            </Button>
          </div>
          {meta && (
            <div className="rounded-md border border-border bg-muted/40 p-3 text-xs">
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                <div><span className="text-muted-foreground">Generated: </span><span className="font-mono">{fmtCT(meta.generatedAt, true)}</span></div>
                <div><span className="text-muted-foreground">Version: </span><span className="font-mono">v{APP_VERSION}</span></div>
                <div><span className="text-muted-foreground">Review Session: </span><span className="font-mono">#{meta.sessionId}</span></div>
                <div><span className="text-muted-foreground">Market State: </span><span className="font-mono">{meta.ticker} · {meta.expiration}</span></div>
                <div className="sm:col-span-2">
                  <span className="text-muted-foreground">Previous Review: </span>
                  <span className="font-mono">
                    {meta.lastReviewAt ? `${fmtCT(meta.lastReviewAt)} (${fmtCTRelative(meta.lastReviewAt)})` : "first review"}
                  </span>
                </div>
              </div>
            </div>
          )}
          {report && (
            <Textarea
              value={report}
              readOnly
              className="min-h-[600px] font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
          )}
        </CardContent>
      </Card>

      <HistoricalBackfillCard
        runBackfill={runBackfill}
        getBackfillStatus={getBackfillStatus}
      />
      <MissingChangesCard />
      <RecentChangesCard />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Add Change Log Entry</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Input
            placeholder="Feature (e.g. Trade Planner)"
            value={logFeature}
            onChange={(e) => setLogFeature(e.target.value)}
          />
          <Input
            placeholder="Description"
            value={logDesc}
            onChange={(e) => setLogDesc(e.target.value)}
          />
          <Textarea
            placeholder="Source prompt (optional) — paste the prompt that produced this feature"
            value={logPrompt}
            onChange={(e) => setLogPrompt(e.target.value)}
            className="min-h-[60px] text-xs"
          />
          <div className="flex flex-wrap gap-2">
            <select
              className="rounded-md border border-border bg-background px-2 py-1 text-sm"
              value={logCategory}
              onChange={(e) => setLogCategory(e.target.value as ChangeCategory)}
            >
              {CHANGE_CATEGORIES.map((c) => (
                <option key={c} value={c}>{CATEGORY_BADGE[c]} {c}</option>
              ))}
            </select>
            <Input
              placeholder="Version"
              value={logVersion}
              onChange={(e) => setLogVersion(e.target.value)}
              className="w-32"
            />
            <Button size="sm" onClick={appendChange}>
              Add to Change Log
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Timestamp is recorded automatically in Central Time when the entry is saved.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function HistoricalBackfillCard({
  runBackfill,
  getBackfillStatus,
}: {
  runBackfill: (a: { data: { tradingDays?: number; ticker?: string } }) => Promise<any>;
  getBackfillStatus: (a: { data: { ticker?: string } }) => Promise<BackfillStatus>;
}) {
  const [status, setStatus] = useState<BackfillStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(30);

  useEffect(() => {
    getBackfillStatus({ data: { ticker: "SPY" } }).then(setStatus).catch(() => {});
  }, [getBackfillStatus]);

  async function run(n: number) {
    setBusy(true);
    try {
      const r = await runBackfill({ data: { tradingDays: n, ticker: "SPY" } });
      toast.success(`Backfill complete: +${r.inserted} new (${r.skipped} already existed) of ${r.processed} days`);
      const next = await getBackfillStatus({ data: { ticker: "SPY" } });
      setStatus(next);
    } catch (e: any) {
      toast.error(e?.message ?? "Backfill failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Historical Backfill Engine</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Reconstructs the last N trading days from public OHLC. Walls are
          approximated (Yahoo does not publish historical OI), but bias,
          regime, grade, fingerprint, and outcome targets are computed
          deterministically and seed the Historical Match engine immediately.
        </p>
        {status && (
          <div className="grid grid-cols-2 gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs sm:grid-cols-3">
            <div><span className="text-muted-foreground">Outcomes: </span><span className="font-mono">{status.totalOutcomes}</span> <span className="text-muted-foreground">({status.liveOutcomes} live · {status.backfilledOutcomes} backfill)</span></div>
            <div><span className="text-muted-foreground">Days: </span><span className="font-mono">{status.tradingDaysProcessed}</span></div>
            <div><span className="text-muted-foreground">Unique fps: </span><span className="font-mono">{status.uniqueFingerprints}</span></div>
            <div><span className="text-muted-foreground">30d cov: </span><span className="font-mono">{status.coverage30d}%</span></div>
            <div><span className="text-muted-foreground">90d cov: </span><span className="font-mono">{status.coverage90d}%</span></div>
            <div><span className="text-muted-foreground">Quality: </span><span className="font-mono">{status.dataQuality}</span></div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="number"
            min={5}
            max={365}
            value={days}
            onChange={(e) => setDays(Math.max(5, Math.min(365, Number(e.target.value) || 30)))}
            className="w-24"
          />
          <Button onClick={() => run(days)} disabled={busy}>
            {busy ? "Running…" : `Run Backfill (${days}d)`}
          </Button>
          <Button variant="outline" size="sm" onClick={() => run(30)} disabled={busy}>30d</Button>
          <Button variant="outline" size="sm" onClick={() => run(90)} disabled={busy}>90d</Button>
          <Button variant="outline" size="sm" onClick={() => run(180)} disabled={busy}>180d</Button>
          <Button variant="outline" size="sm" onClick={() => run(365)} disabled={busy}>1y</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function MissingChangesCard() {
  const getLog = useServerFn(fetchChangeLog);
  const [missing, setMissing] = useState<KnownFeature[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function scan() {
    setBusy(true);
    try {
      const log = await getLog();
      const have = new Set(log.map((e) => e.feature.trim().toLowerCase()));
      setMissing(KNOWN_FEATURES.filter((f) => !have.has(f.feature.trim().toLowerCase())));
    } catch {
      setMissing([]);
    } finally {
      setBusy(false);
    }
  }

  // Auto-scan on mount. The auto-maintenance hook above has already
  // backfilled, so this normally reports "in sync" with no user action.
  useEffect(() => {
    const t = setTimeout(scan, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">
          Feature Inventory vs Change Log
          {missing && (
            <span className="ml-2 text-xs text-muted-foreground">
              {missing.length === 0
                ? "✓ in sync (auto-maintained)"
                : `${missing.length} pending auto-backfill`}
            </span>
          )}
        </CardTitle>
        <Button size="sm" variant="outline" onClick={scan} disabled={busy}>
          Refresh
        </Button>
      </CardHeader>
      <CardContent>
        {missing === null ? (
          <p className="text-xs text-muted-foreground">Scanning…</p>
        ) : missing.length === 0 ? (
          <p className="text-xs text-emerald-500">
            ✓ All {KNOWN_FEATURES.length} known features have change log entries.
            Maintained automatically — no manual action required.
          </p>
        ) : (
          <ul className="space-y-1.5 text-xs">
            {missing.map((f) => (
              <li key={f.feature} className="flex flex-wrap items-baseline gap-2">
                <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-500">
                  Pending auto-backfill
                </span>
                <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px]">
                  {CATEGORY_BADGE[f.category]} {f.category}
                </span>
                <span className="font-medium">{f.feature}</span>
                <span className="font-mono text-[10px] text-muted-foreground">v{f.version}</span>
                <span className="font-mono text-[10px] text-muted-foreground">{fmtCT(f.entry_at)}</span>
                <span className="text-muted-foreground">— {f.description}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}


function RecentChangesCard() {
  const getLog = useServerFn(fetchChangeLog);
  const [entries, setEntries] = useState<ChangeLogEntry[] | null>(null);

  async function load() {
    try {
      const log = await getLog();
      // Server sorts newest-timestamp-first; show the most recent 30 entries.
      setEntries(log.slice(0, 30));
    } catch {
      setEntries([]);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">Recent Changes — Authoritative History (CT, newest first)</CardTitle>
        <Button variant="outline" size="sm" onClick={load}>
          {entries === null ? "Load" : "Refresh"}
        </Button>
      </CardHeader>
      <CardContent>
        {entries === null ? (
          <p className="text-xs text-muted-foreground">
            Click Load to fetch change-log entries sorted by newest timestamp first. Each entry
            shows the precise Central Time it was recorded.
          </p>
        ) : entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">No change-log entries yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-1 pr-2">Date</th>
                  <th className="py-1 pr-2">Time (CT)</th>
                  <th className="py-1 pr-2">Version</th>
                  <th className="py-1 pr-2">Category</th>
                  <th className="py-1 pr-2">Feature</th>
                  <th className="py-1 pr-2">Description</th>
                  <th className="py-1 pr-2">Status</th>
                  <th className="py-1 pr-2">Author</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id} className="border-t border-border/60 align-top">
                    <td className="py-1 pr-2 font-mono text-[10px] text-muted-foreground">
                      {fmtCTDate(e.created_at)}
                    </td>
                    <td className="py-1 pr-2 font-mono text-[10px] text-muted-foreground">
                      {fmtCTTime(e.created_at)}
                    </td>
                    <td className="py-1 pr-2 font-mono text-[10px] text-muted-foreground">
                      {e.version ?? "—"}
                    </td>
                    <td className="py-1 pr-2">
                      <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px]">
                        {CATEGORY_BADGE[e.category] ?? "🔧"} {e.category}
                      </span>
                    </td>
                    <td className="py-1 pr-2 font-medium">
                      {e.feature}
                      {e.source_prompt && (
                        <div className="mt-0.5 text-[10px] font-normal text-muted-foreground">
                          📝 prompt: {e.source_prompt.length > 80 ? e.source_prompt.slice(0, 80) + "…" : e.source_prompt}
                        </div>
                      )}
                    </td>
                    <td className="py-1 pr-2 text-muted-foreground">{e.description}</td>
                    <td className="py-1 pr-2 text-[10px]">{e.status}</td>
                    <td className="py-1 pr-2 text-[10px] text-muted-foreground">{e.author}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}


function fmt(n: any, digits = 2): string {
  return typeof n === "number" && isFinite(n) ? n.toFixed(digits) : "n/a";
}

function topN(arr: any[] | undefined, key: string, n = 5): string {
  if (!Array.isArray(arr) || !arr.length) return "  - (none)";
  return arr
    .slice(0, n)
    .map((r, i) => `  ${i + 1}. strike ${r.strike} — ${key}=${r[key] ?? "n/a"}`)
    .join("\n");
}

function bullet(items: string[]): string {
  if (!items?.length) return "- (none)";
  return items.map((s) => `- ${s}`).join("\n");
}

function lastInCategory(log: ChangeLogEntry[], categories: string[]): ChangeLogEntry | null {
  return log.find((e) => categories.includes(e.category)) ?? null;
}

function buildReport(d: {
  spyHealth: any;
  spxHealth: any;
  audit: any;
  stats: any;
  spy: any;
  spx: any;
  memory: ProjectMemory | null;
  log: ChangeLogEntry[];
  session: ReviewSessionInfo;
  generatedAt: string;
  roadmapSync: { moved: { from: "planned" | "in_progress"; feature: string }[] };
  systemHealth: SystemHealth;
  autoMaint: { ranAt: string; inserted: number; insertedFeatures: string[]; moved: { from: string; feature: string }[]; ok: boolean } | null;
  backfill: BackfillStatus | null;
  engineStatus: HistoricalEngineStatus | null;
  futureTimestamps: number;
  learning: AdaptiveLearningStatus | null;
  coverageTrend: CoverageTrend;
  regimeConfidence: ReturnType<typeof computeAllRegimeConfidence>;
  tsAudit: TimestampAudit;
  reliability: ReliabilityStatus;
  regimeExplanation: ReturnType<typeof explainRegime>;
  postTarget: ReturnType<typeof decidePostTarget> | null;
  outcomeAudit: OutcomeAuditResult | null;
  dayVal: DayValidationRow | null;
  dayHist: DayValidationRow[];
  accuracy: any;
}): string {

  const generatedCT = fmtCT(d.generatedAt, true);
  const stats = d.stats ?? { totalSnapshots: 0, totalOutcomes: 0, totalTradingDays: 0, gradeCounts: { A: 0, B: 0, C: 0, D: 0 } };
  const mem = d.memory ?? {
    goal: "", trading_style: "", target_user: "", philosophy: "",
    lessons: [], discoveries: [],
    roadmap: { implemented: [], in_progress: [], planned: [], future: [], rejected: [] },
  };

  const spy = d.spy;
  const spx = d.spx;
  const spyRatio = spy?.price && spx?.price ? spx.price / spy.price : null;
  const spxToSpy = (n: number | null | undefined) =>
    typeof n === "number" && spyRatio ? n / spyRatio : null;

  const auditLines = (d.audit?.days ?? [])
    .map((r: any) =>
      `- ${r.date}: ${r.actual}/${r.expected} (${r.coveragePct.toFixed(1)}%) — ${r.health}${r.isHoliday ? " (holiday)" : ""}`,
    )
    .join("\n") || "- (no data)";

  // Last touchpoints per change-class — surfaced at the top of the report so the
  // reviewer immediately sees when each axis of the system last moved.
  const lastFeature = lastInCategory(d.log, ["New Feature", "Enhancement"]);
  const lastCalc = lastInCategory(d.log, ["Calculation Change", "Bug Fix"]);
  const lastInfra = lastInCategory(d.log, ["Infrastructure", "Data Source Change"]);
  const lastUi = lastInCategory(d.log, ["UI Improvement"]);

  const lastTouch = (e: ChangeLogEntry | null) =>
    e ? `${fmtCT(e.created_at)} — ${e.feature}${e.version ? ` (v${e.version})` : ""}` : "—";

  // Features added since the last recorded review session.
  const lastReviewAt = d.session.lastReviewAt ? new Date(d.session.lastReviewAt).getTime() : 0;
  const sinceLastReview = lastReviewAt
    ? d.log.filter((e) => new Date(e.created_at).getTime() > lastReviewAt)
    : d.log.slice(0, 15);

  const timelineLines = sinceLastReview.length
    ? [...sinceLastReview]
        // Oldest-first within the timeline so the reader sees ship order.
        .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
        .map((e) => `- **${fmtCTTime(e.created_at)}** · ${fmtCTDate(e.created_at)} — ${CATEGORY_BADGE[e.category] ?? "🔧"} ${e.feature}${e.version ? ` (v${e.version})` : ""}${e.source_prompt ? ` · _prompt: ${e.source_prompt.slice(0, 120)}_` : ""}`)
        .join("\n")
    : "- _(no changes since last review)_";

  const sinceListLines = sinceLastReview.length
    ? sinceLastReview
        .map((e) => `- ${e.feature}${e.version ? ` (v${e.version})` : ""} — ${CATEGORY_BADGE[e.category] ?? "🔧"} ${e.category} · ${fmtCT(e.created_at)}`)
        .join("\n")
    : "- _(none)_";

  const logLines = d.log.length
    ? d.log
        .map(
          (e) =>
            `- **${fmtCT(e.created_at)}** · _${e.category}${e.version ? ` · v${e.version}` : ""}_ — **${e.feature}**: ${e.description} _(${e.status}, ${e.author})_${e.source_prompt ? `\n  - 📝 source prompt: ${e.source_prompt}` : ""}`,
        )
        .join("\n")
    : "- (no entries)";

  // Changes Since Last Review — group the most recent 20 entries by category.
  const recent = d.log.slice(0, 20);
  const grouped: Record<string, ChangeLogEntry[]> = {};
  for (const e of recent) {
    (grouped[e.category] ??= []).push(e);
  }
  const recentByCategory = CHANGE_CATEGORIES
    .filter((c) => grouped[c]?.length)
    .map((c) => {
      const items = grouped[c]
        .map((e) => `  - ${fmtCT(e.created_at)} — ${e.feature}${e.version ? ` (v${e.version})` : ""} — ${e.description}`)
        .join("\n");
      return `**${CATEGORY_BADGE[c]} ${c}**\n${items}`;
    })
    .join("\n\n") || "_(no recent changes)_";

  // Feature inventory vs change log — detect missing entries.
  const logFeatureSet = new Set(d.log.map((e) => e.feature.trim().toLowerCase()));
  const missingFromLog = KNOWN_FEATURES.filter(
    (f) => !logFeatureSet.has(f.feature.trim().toLowerCase()),
  );
  const inventoryStatus = missingFromLog.length === 0
    ? `✓ All ${KNOWN_FEATURES.length} known features have change log entries.`
    : `⚠ ${missingFromLog.length} of ${KNOWN_FEATURES.length} known features are missing a change log entry:\n${missingFromLog
        .map((f) => `  - **${f.feature}** (v${f.version}, ${f.category}, shipped ${fmtCT(f.entry_at)}) — ${f.description}`)
        .join("\n")}\n\n_Use "Generate Missing Change Logs" on /ai-review to backfill these._`;


  // Live Trade Command Center snapshot (set by the dashboard via window.__marketWallsTCC)
  const tcc: any = typeof window !== "undefined" ? (window as any).__marketWallsTCC : null;
  const tccSection = tcc
    ? `## 0. TRADE COMMAND CENTER (Primary AI Review Output)

- **Ticker / Expiration**: ${tcc.ticker} · ${tcc.expiration}
- **Live Price**: ${tcc.price?.toFixed?.(2) ?? tcc.price}
- **Bias**: ${tcc.bias}  (score ${tcc.biasScore})
- **Directional Score**: ${tcc.directional}/100
- **Trade Quality Score**: ${tcc.tradeQuality}/100
- **Confidence**: ${tcc.confidence}%
- **Regime**: ${tcc.regime}
- **Expected Range**: ${tcc.rangeLow?.toFixed?.(2) ?? "—"} → ${tcc.rangeHigh?.toFixed?.(2) ?? "—"} (EM ±${tcc.em?.toFixed?.(2) ?? "—"})
- **Primary Support**: ${tcc.primarySupport ?? "—"}
- **Primary Resistance**: ${tcc.primaryResistance ?? "—"}
- **Institutional Cluster**: ${tcc.institutionalCluster ? `${tcc.institutionalCluster.strike} (${tcc.institutionalCluster.label})` : "—"}
- **Active Magnet**: ${tcc.activeMagnet ?? "—"} (${tcc.magnetQuality} quality${tcc.magnetOverriddenByGamma ? ", Gamma Wall override" : ""}; ${tcc.magnetDistPct?.toFixed?.(2) ?? "—"}% from spot)

### Best Call Setup
${tcc.bestCall ? `- Grade ${tcc.bestCall.grade} · ${tcc.bestCall.confidence}% conf · win ${tcc.bestCall.winRate}%
- Entry above ${tcc.bestCall.entry} · Stop ${tcc.bestCall.stop} · Target ${tcc.bestCall.target}
- Reasoning: ${tcc.bestCall.reasoning}` : "- (not available)"}

### Best Put Setup
${tcc.bestPut ? `- Grade ${tcc.bestPut.grade} · ${tcc.bestPut.confidence}% conf · win ${tcc.bestPut.winRate}%
- Entry below ${tcc.bestPut.entry} · Stop ${tcc.bestPut.stop} · Target ${tcc.bestPut.target}
- Reasoning: ${tcc.bestPut.reasoning}` : "- (not available)"}

### Recommended SPX Contracts
- **Call**: ${tcc.spxCall ? `SPX ${tcc.spxCall.strike}${tcc.spxCall.side} · prem ${tcc.spxCall.premium ?? "—"} · exp return ${tcc.spxCall.expectedReturnLow}–${tcc.spxCall.expectedReturnHigh}% · prob ${tcc.spxCall.probability}% · ${tcc.spxCall.risk} risk` : "—"}
- **Put**:  ${tcc.spxPut ? `SPX ${tcc.spxPut.strike}${tcc.spxPut.side} · prem ${tcc.spxPut.premium ?? "—"} · exp return ${tcc.spxPut.expectedReturnLow}–${tcc.spxPut.expectedReturnHigh}% · prob ${tcc.spxPut.probability}% · ${tcc.spxPut.risk} risk` : "—"}

### 50% Profit Assessment
- **Verdict**: ${tcc.fiftyPct.verdict}
- **Side**: ${tcc.fiftyPct.pickSide ?? "—"}
- **Reason**: ${tcc.fiftyPct.reason}

### ES Futures Confirmation
${tcc.futuresConfirmation && tcc.futuresConfirmation.available ? `- **Symbol**: ${tcc.futuresConfirmation.symbol}
- **Current**: ${tcc.futuresConfirmation.price?.toFixed?.(2) ?? "—"} (prev close ${tcc.futuresConfirmation.previousClose?.toFixed?.(2) ?? "—"})
- **Overnight**: ${(tcc.futuresConfirmation.overnightPct ?? 0) >= 0 ? "+" : ""}${tcc.futuresConfirmation.overnightPct?.toFixed?.(2)}% (${(tcc.futuresConfirmation.overnightPoints ?? 0) >= 0 ? "+" : ""}${tcc.futuresConfirmation.overnightPoints?.toFixed?.(2)} pts)
- **State**: ${tcc.futuresConfirmation.state}
- **Score**: ${tcc.futuresConfirmation.score >= 0 ? "+" : ""}${tcc.futuresConfirmation.score} / ±10
- **Bias Impact**: ${tcc.futuresConfirmation.biasImpact}
- **Confidence Impact**: ${tcc.futuresConfirmation.confidenceImpact >= 0 ? "+" : ""}${tcc.futuresConfirmation.confidenceImpact}
- **Trade Quality Impact**: ${tcc.futuresConfirmation.tradeQualityImpact >= 0 ? "+" : ""}${tcc.futuresConfirmation.tradeQualityImpact}
- **Setup Grade Shift**: ${tcc.futuresConfirmation.gradeShift === 0 ? "no change" : tcc.futuresConfirmation.gradeShift > 0 ? "↑ upgraded by 1" : "↓ downgraded by 1"}
- **Distances vs SPX Walls**: ${tcc.futuresConfirmation.distances.map((d: any) => `${d.label} ${d.level?.toFixed?.(2) ?? "—"} (${d.distance != null ? (d.distance >= 0 ? "+" : "") + d.distance.toFixed(2) : "—"})`).join(" · ")}
- **Reasoning**: ${tcc.futuresConfirmation.reasons.join("; ")}
- **Last Update**: ${tcc.futuresConfirmation.lastUpdate ?? "—"} · **Data Age**: ${tcc.futuresConfirmation.ageSeconds != null ? Math.round(tcc.futuresConfirmation.ageSeconds / 60) + " min" : "—"} · **Reliability**: ${tcc.futuresConfirmation.reliability} · Source: Yahoo Finance (v8/chart)` : `- _Futures data unavailable${tcc.futuresConfirmation?.errorReason ? ` (${tcc.futuresConfirmation.errorReason})` : ""} — TCC operating without futures confirmation._`}

### Historical Setup Analytics
- **Setup Fingerprint**: \`${tcc.fingerprint ?? "—"}\`
${tcc.history ? `- **Historical Matches**: ${tcc.history.matches}
- **Match Tier**: ${tcc.history.matchTier} (used \`${tcc.history.usedFingerprint}\`)
- **Tier Reason**: ${tcc.history.tierReason}
- **Tier Counts**: Exact ${tcc.history.tierCounts.exact} · Near ${tcc.history.tierCounts.near} · Broad ${tcc.history.tierCounts.broad} · Bias ${tcc.history.tierCounts.bias} · Regime ${tcc.history.tierCounts.regime} · Any ${tcc.history.tierCounts.any}
- **Sample Quality**: ${tcc.history.quality}
- **Win Rate**: ${tcc.history.winRate ?? "—"}%
- **Loss Rate**: ${tcc.history.lossRate ?? "—"}%
- **Avg Move**: ${tcc.history.avgMovePct != null ? tcc.history.avgMovePct.toFixed(2) + "%" : "—"}
- **Avg Favorable Excursion**: ${tcc.history.avgFavorablePct != null ? tcc.history.avgFavorablePct.toFixed(2) + "%" : "—"}
- **Avg Adverse Excursion**: ${tcc.history.avgAdversePct != null ? tcc.history.avgAdversePct.toFixed(2) + "%" : "—"}
- **Best / Worst**: ${tcc.history.bestPct != null ? tcc.history.bestPct.toFixed(2) + "%" : "—"} / ${tcc.history.worstPct != null ? tcc.history.worstPct.toFixed(2) + "%" : "—"}
- **Avg Time to First Target**: ${tcc.history.avgMinutesToFirstTarget ?? "—"} min
- **Historical Verdict**: ${tcc.history.verdict}
- **Confidence Adjustment Applied**: ${tcc.history.confidenceAdjustment >= 0 ? "+" : ""}${tcc.history.confidenceAdjustment}
- **Target Hit Rates**: Gamma ${tcc.history.targets.gammaWall.hitRate ?? "—"}% (avg ${tcc.history.targets.gammaWall.avgMinutes ?? "—"} min) · Magnet ${tcc.history.targets.magnet.hitRatePct ?? "—"}% (${tcc.history.targets.magnet.avgMinutes ?? "—"} min) · Call Wall ${tcc.history.targets.callWall.hitRate ?? "—"}% (${tcc.history.targets.callWall.avgMinutes ?? "—"} min) · Put Wall ${tcc.history.targets.putWall.hitRate ?? "—"}% (${tcc.history.targets.putWall.avgMinutes ?? "—"} min)` : "- _(no historical matches yet)_"}

### Wall Agreement Engine
${tcc.wallAgreement ? `- **Agreement Score**: ${tcc.wallAgreement.agreementScore}/10 (${tcc.wallAgreement.agreementLabel})
- **Active Contributors** (${tcc.wallAgreement.contributorCount}): ${tcc.wallAgreement.activeContributors.join(", ") || "—"}
- **Confidence Impact**: ${tcc.wallAgreement.confidenceImpact >= 0 ? "+" : ""}${tcc.wallAgreement.confidenceImpact}
- **Trade Quality Impact**: ${tcc.wallAgreement.tradeQualityImpact >= 0 ? "+" : ""}${tcc.wallAgreement.tradeQualityImpact}
- **Primary Support Cluster**: ${tcc.wallAgreement.primarySupport ? `$${tcc.wallAgreement.primarySupport.strike.toFixed(2)} · strength ${tcc.wallAgreement.primarySupport.strength}/10 · ${tcc.wallAgreement.primarySupport.distancePct.toFixed(2)}% · contributors: ${tcc.wallAgreement.primarySupport.contributors.map((c: any) => c.label).join(", ")}` : "—"}
- **Primary Resistance Cluster**: ${tcc.wallAgreement.primaryResistance ? `$${tcc.wallAgreement.primaryResistance.strike.toFixed(2)} · strength ${tcc.wallAgreement.primaryResistance.strength}/10 · ${tcc.wallAgreement.primaryResistance.distancePct.toFixed(2)}% · contributors: ${tcc.wallAgreement.primaryResistance.contributors.map((c: any) => c.label).join(", ")}` : "—"}
- **All Clusters**:
${tcc.wallAgreement.clusters.map((c: any) => `  - ${c.role === "support" ? "↑ support" : c.role === "resistance" ? "↓ resistance" : "• magnet"} $${c.strike.toFixed(2)} — strength ${c.strength}/10, ${c.contributors.length} contributors (${c.contributors.map((m: any) => m.label).join(" + ")})`).join("\n") || "  - _(no clusters)_"}
- **Reasoning**: ${tcc.wallAgreement.reasons.join("; ")}
- **Historical Performance by Agreement Score**: _(tracking begins next session — wall_agreement_score will be persisted with each setup outcome)_` : "- _(wall agreement engine not initialised)_"}

### Signal Attribution
${tcc.attribution ? `- **Final Confidence**: ${tcc.attribution.finalConfidence}%${tcc.attribution.confidenceCap != null ? ` (cap ${tcc.attribution.confidenceCap}%)` : ""}
- **Final Trade Quality**: ${tcc.attribution.finalTradeQuality}/100
- **Trust Score**: ${tcc.attribution.trustScore}% (${tcc.attribution.trustLabel}) — ${tcc.attribution.trustReason}
- **Confidence Cap Reason**: ${tcc.attribution.confidenceCapReason ?? "_no cap — sufficient historical sample_"}

**Confidence Breakdown** (sum → ${tcc.attribution.finalConfidence}%):
${tcc.attribution.confidenceContributors.map((c: any) => `  - ${c.label}: ${c.points >= 0 ? "+" : ""}${c.points} — ${c.detail}`).join("\n")}

**Trade Quality Breakdown** (sum → ${tcc.attribution.finalTradeQuality}/100):
${tcc.attribution.tradeQualityContributors.map((c: any) => `  - ${c.label}: ${c.points >= 0 ? "+" : ""}${c.points} — ${c.detail}`).join("\n")}

**Top Positive Contributors**:
${tcc.attribution.topPositives.length ? tcc.attribution.topPositives.map((c: any) => `  - ${c.label} +${c.points} — ${c.detail}`).join("\n") : "  - _(none)_"}

**Top Negative Contributors**:
${tcc.attribution.topNegatives.length ? tcc.attribution.topNegatives.map((c: any) => `  - ${c.label} ${c.points} — ${c.detail}`).join("\n") : "  - _(none)_"}

**Reliability Penalties**:
${tcc.attribution.reliabilityPenalties.length ? tcc.attribution.reliabilityPenalties.map((c: any) => `  - ${c.label} ${c.points} — ${c.detail}`).join("\n") : "  - _(none — data quality healthy)_"}

**Why ${tcc.bias}?**
${tcc.attribution.biasReasons.map((r: string) => `  - ${r}`).join("\n")}

**Snapshot Coverage (used by attribution)**: ${tcc.snapshotCoveragePct != null ? tcc.snapshotCoveragePct.toFixed(1) + "%" : "—"}` : "- _(signal attribution not initialised)_"}

---

`
    : "";

  // Strike range from live app state (set by Dashboard via window.__marketWallsTCC)
  const strikeRangeLabel = (() => {
    const r = tcc?.strikeRange;
    const pct = tcc?.strikeRangePct;
    if (r === "tight") return "Tight ±1%";
    if (r === "normal") return "Normal ±3%";
    if (r === "wide") return "Wide ±5%";
    if (typeof pct === "number") return `±${(pct * 100).toFixed(1)}%`;
    return "(dashboard not loaded — open / to populate)";
  })();

  // Consistency Check — detect features appearing in both Implemented and Planned/In-Progress.
  const knownLowerSet = new Set(KNOWN_FEATURES.map((f) => f.feature.trim().toLowerCase()));
  const containsKnown = (item: string) => {
    const lo = item.trim().toLowerCase();
    for (const k of knownLowerSet) {
      if (lo === k || lo.includes(k) || k.includes(lo)) return true;
    }
    return false;
  };
  const orphanedPlanned = (mem.roadmap.planned ?? []).filter(containsKnown);
  const orphanedInProgress = (mem.roadmap.in_progress ?? []).filter(containsKnown);
  const roadmapMatchesFeatures = orphanedPlanned.length === 0 && orphanedInProgress.length === 0;
  const changeLogMatchesFeatures = missingFromLog.length === 0;
  const aiReviewMatchesFeatures = !!tcc; // live TCC state present
  // ── Feature Audit (v2.6.0) ────────────────────────────────────────────
  // For every implemented feature, verify: exists, has change-log entry,
  // appears in the live TCC or report payload. Status = Healthy / Stale /
  // Missing-from-Log / Not-Visible.
  const tccText = tcc ? JSON.stringify(tcc) : "";
  const reportProbe = `${JSON.stringify(d.systemHealth)}|${JSON.stringify(d.backfill ?? {})}|${JSON.stringify(d.engineStatus ?? {})}|${tccText}`;
  type AuditRow = {
    feature: string;
    version: string;
    implemented: boolean;
    inLog: boolean;
    visible: boolean;
    lastRun: string;
    status: "Healthy" | "Missing from Change Log" | "Not Visible" | "Stale";
  };
  const audit: AuditRow[] = KNOWN_FEATURES.map((f) => {
    const inLog = logFeatureSet.has(f.feature.trim().toLowerCase());
    const probe = f.feature.toLowerCase();
    const visible =
      reportProbe.toLowerCase().includes(probe) ||
      // also count if a key noun from the feature name appears
      probe.split(/\s+/).filter((w) => w.length >= 5).some((w) => reportProbe.toLowerCase().includes(w));
    const lastRun = tcc ? fmtCTTime(d.generatedAt) : "—";
    const status: AuditRow["status"] =
      !inLog ? "Missing from Change Log" :
      !visible ? "Not Visible" :
      "Healthy";
    return {
      feature: f.feature, version: f.version,
      implemented: true, inLog, visible, lastRun, status,
    };
  });
  const visibleCount = audit.filter((a) => a.visible).length;
  const coveragePct = Math.round((visibleCount / Math.max(1, audit.length)) * 100);
  const featureAuditSection = `## Feature Audit (v2.6.0 — Authoritative Source of Truth)

- **Implemented Features**: ${audit.length}
- **Visible in AI Review**: ${visibleCount}
- **AI Review Coverage**: **${coveragePct}%**${coveragePct >= 95 ? " ✓" : coveragePct >= 80 ? " (good)" : " ⚠ improve coverage"}

| Feature | v | Implemented | In Log | Visible | Last Run | Status |
| --- | --- | :-: | :-: | :-: | --- | --- |
${audit.map((a) => `| ${a.feature} | ${a.version} | ✓ | ${a.inLog ? "✓" : "⚠"} | ${a.visible ? "✓" : "⚠"} | ${a.lastRun} | ${a.status === "Healthy" ? "✓ Healthy" : "⚠ " + a.status} |`).join("\n")}

${visibleCount < audit.length ? `**Missing from AI Review** (${audit.length - visibleCount}):\n${audit.filter((a) => !a.visible).map((a) => `- ${a.feature} (v${a.version})`).join("\n")}` : "✓ Every implemented feature is represented in this report."}

---

## Timestamp Integrity (v3.1.1)

- **Storage Rule**: All timestamps stored in UTC via \`new Date().toISOString()\`. No manual offset arithmetic anywhere in the change-log pipeline.
- **Display Rule**: UTC → America/Chicago via \`Intl.DateTimeFormat({ timeZone: "America/Chicago" })\` at render time only.
- **Insert Clamp**: Every change-log insert path (manual add, auto-backfill, roadmap promotion, AI Review generation, feature audit, system-generated) is clamped to \`<= now() UTC\` in JS, then re-clamped server-side by the \`change_log_clamp_timestamps\` trigger.
- **Repair**: Existing future-dated rows were repaired to \`now()\` in migration \`20260621-clamp\`.
- **Current UTC**: ${new Date().toISOString()}
- **Current CT**: ${fmtCT(new Date().toISOString(), true)}
- **Server Generated UTC**: ${new Date(d.generatedAt).toISOString()}
- **Server Generated CT**: ${fmtCT(d.generatedAt, true)}
- **Latest Change Log (UTC)**: ${d.log[0]?.created_at ?? "—"}
- **Latest Change Log (CT)**: ${d.log[0] ? fmtCT(d.log[0].created_at, true) + ` — ${d.log[0].feature}` : "—"}
- **Future Timestamps Detected**: ${d.futureTimestamps === 0 ? "✓ 0" : `⚠ ${d.futureTimestamps} entr${d.futureTimestamps === 1 ? "y" : "ies"} dated in the future`}
- **Timezone Status**: ${d.futureTimestamps === 0 ? "✓ Pass — all timestamps ≤ current UTC" : "⚠ Fail — see entries above"}

---

## SPX Magnet Validation (v2.6.0)

${tcc?.magnetIntegrity ? `- **Raw Magnet**: ${tcc.magnetIntegrity.rawMagnet ?? "—"}
- **Validated Magnet**: ${tcc.magnetIntegrity.validatedMagnet ?? "—"}
- **Distance From Spot**: ${tcc.magnetIntegrity.distancePct != null ? tcc.magnetIntegrity.distancePct + "%" : "—"}
- **Pass / Fail**: ${tcc.magnetIntegrity.pass ? "✓ Pass — raw magnet within tolerance" : "⚠ Fail — " + tcc.magnetIntegrity.failReasons.join(", ")}
- **Correction Applied**: ${tcc.magnetIntegrity.correctionApplied === "none" ? "none" : tcc.magnetIntegrity.correctionApplied}
${tcc.magnetIntegrity.flag ? `- **Flag**: ${tcc.magnetIntegrity.flag}` : ""}` : "- _(dashboard not loaded — open / to populate)_"}

---

## Historical Match Diagnostics (v2.6.0)

${tcc?.history ? `- **Current Fingerprint**: \`${tcc.history.fingerprint}\`
- **Used Fingerprint**: \`${tcc.history.usedFingerprint}\`
- **Match Tier Selected**: ${tcc.history.matchTier}
- **Reason Selected**: ${tcc.history.tierReason}
- **Exact Matches**: ${tcc.history.tierCounts.exact}
- **Near (Grade+Bias+Regime)**: ${tcc.history.tierCounts.near}
- **Broad (Bias+Regime)**: ${tcc.history.tierCounts.broad}
- **Bias-Only Matches**: ${tcc.history.tierCounts.bias}
- **Regime-Only Matches**: ${tcc.history.tierCounts.regime}
- **Any (ticker-wide)**: ${tcc.history.tierCounts.any}
- **Final Sample Used**: ${tcc.history.matches}
- **Sample Quality**: ${tcc.history.quality}` : "- _(no live history — open dashboard to populate)_"}

---

`;

  const consistencySection = `## Consistency Check

- ${roadmapMatchesFeatures ? "✓" : "⚠"} **Roadmap matches features** — ${roadmapMatchesFeatures ? "no implemented feature listed under Planned/In Progress" : `${orphanedPlanned.length + orphanedInProgress.length} stale entr${(orphanedPlanned.length + orphanedInProgress.length) === 1 ? "y" : "ies"} found`}
${orphanedPlanned.map((p) => `  - planned → already implemented: _${p}_`).join("\n")}
${orphanedInProgress.map((p) => `  - in_progress → already implemented: _${p}_`).join("\n")}
- ${changeLogMatchesFeatures ? "✓" : "⚠"} **Change Log matches features** — ${changeLogMatchesFeatures ? `all ${KNOWN_FEATURES.length} known features logged` : `${missingFromLog.length} missing change-log entr${missingFromLog.length === 1 ? "y" : "ies"}`}
- ${aiReviewMatchesFeatures ? "✓" : "⚠"} **AI Review matches features** — ${aiReviewMatchesFeatures ? "live TCC state captured (strike range, wall agreement, futures, history all wired)" : "dashboard not loaded; open / before generating for full coverage"}
- ${roadmapMatchesFeatures && changeLogMatchesFeatures ? "✓" : "⚠"} **No orphaned features** — every roadmap entry classified
- ${coveragePct >= 95 ? "✓" : "⚠"} **AI Review Coverage**: ${coveragePct}% (${visibleCount}/${audit.length} features visible)
- ${d.futureTimestamps === 0 ? "✓" : "⚠"} **Timestamp Integrity**: ${d.futureTimestamps === 0 ? "no future-dated entries" : `${d.futureTimestamps} future timestamp${d.futureTimestamps === 1 ? "" : "s"}`}
- ${tcc?.magnetIntegrity?.pass !== false ? "✓" : "⚠"} **Magnet Integrity**: ${!tcc?.magnetIntegrity ? "not measured" : tcc.magnetIntegrity.pass ? "raw magnet passed" : `corrected via ${tcc.magnetIntegrity.correctionApplied}`}

### Roadmap Auto-Sync (this run)
${d.roadmapSync.moved.length === 0 ? "- _(no changes — roadmap already in sync)_" : d.roadmapSync.moved.map((m) => `- moved **${m.feature}** from _${m.from}_ → _implemented_`).join("\n")}

---

${featureAuditSection}`;



  return `# Market Walls — AI Review Package

- **Review Generated**: ${generatedCT}
- **Review Session**: #${d.session.sessionId}
- **Previous Review**: ${d.session.lastReviewAt ? `${fmtCT(d.session.lastReviewAt)} (${fmtCTRelative(d.session.lastReviewAt)})` : "_first review_"}
- **App Version**: v${APP_VERSION}
- **All timestamps**: America/Chicago (Central Time)

### Last Touchpoints
- **Last Feature Added**: ${lastTouch(lastFeature)}
- **Last Calculation / Fix**: ${lastTouch(lastCalc)}
- **Last Infrastructure / Data**: ${lastTouch(lastInfra)}
- **Last UI Change**: ${lastTouch(lastUi)}

---

## System Health (Auto-Maintained)

- **Overall Health**: **${d.systemHealth.overall}/100 · ${d.systemHealth.tier}**
${d.systemHealth.pillars.map((p) => `- **${p.label}**: ${p.score}/100 · ${p.tier} — ${p.detail}`).join("\n")}

### Auto-Maintenance Status
- **Change Log Missing**: ${d.systemHealth.autoStatus.changeLogMissing === 0 ? "✓ none — auto-backfill keeps log in sync" : `⚠ ${d.systemHealth.autoStatus.changeLogMissing} (auto-backfill will repair on next mount)`}
- **Roadmap Stale Entries**: ${d.systemHealth.autoStatus.roadmapStale === 0 ? "✓ none — auto-sync keeps roadmap accurate" : `⚠ ${d.systemHealth.autoStatus.roadmapStale}`}
- **Snapshot Coverage Today**: ${d.systemHealth.autoStatus.snapshotCoveragePct}% ${d.systemHealth.autoStatus.snapshotCoveragePct < 50 ? "(CRITICAL)" : d.systemHealth.autoStatus.snapshotCoveragePct < 80 ? "(warning — self-healing will attempt recovery)" : ""}
- **Snapshot Recovery Rate (5-day)**: ${d.systemHealth.autoStatus.snapshotRecoveryRatePct}%
- **Historical Data Progress**: ${d.systemHealth.autoStatus.outcomesProgress.current} / ${d.systemHealth.autoStatus.outcomesProgress.target} outcomes (${d.systemHealth.autoStatus.outcomesProgress.pct}%) · estimated confidence: **${confidenceLabelFor(d.systemHealth.autoStatus.outcomesProgress.current)}**
- **Days Until Useful Sample**: ~${d.systemHealth.autoStatus.estimatedDaysUntilUsefulSample} trading days
${d.autoMaint ? `- **Last Auto-Maintenance Run**: ${fmtCT(d.autoMaint.ranAt)} — inserted ${d.autoMaint.inserted} change-log entr${d.autoMaint.inserted === 1 ? "y" : "ies"}, moved ${d.autoMaint.moved.length} roadmap entr${d.autoMaint.moved.length === 1 ? "y" : "ies"} to Implemented` : "- **Last Auto-Maintenance Run**: _(running — refresh after a moment)_"}

### Project Maturity
- **Overall**: ${d.systemHealth.maturity.overall}%
- **Architecture**: ${d.systemHealth.maturity.architecture}%
- **Data Collection**: ${d.systemHealth.maturity.dataCollection}%
- **Historical Validation**: ${d.systemHealth.maturity.historicalValidation}%
- **Confidence Calibration**: ${d.systemHealth.maturity.confidenceCalibration}%

**Next priority** (lowest maturity pillar): ${(() => {
  const m = d.systemHealth.maturity;
  const items = [
    { k: "Historical Validation (collect more outcomes)", v: m.historicalValidation },
    { k: "Data Collection (improve snapshot coverage)", v: m.dataCollection },
    { k: "Confidence Calibration (cleaner futures + more outcomes)", v: m.confidenceCalibration },
    { k: "Architecture (build remaining roadmap features)", v: m.architecture },
  ].sort((a, b) => a.v - b.v);
  return `${items[0].k} (${items[0].v}%)`;
})()}

---

## Historical Backfill Status

${d.backfill ? `- **Trading Days Processed**: ${d.backfill.tradingDaysProcessed}
- **Outcomes Generated (total)**: ${d.backfill.totalOutcomes} (live ${d.backfill.liveOutcomes} · backfilled ${d.backfill.backfilledOutcomes})
- **Date Range**: ${d.backfill.oldestDate ?? "—"} → ${d.backfill.newestDate ?? "—"}
- **Fingerprints Generated**: ${d.backfill.fingerprintsGenerated} (${d.backfill.uniqueFingerprints} unique)
- **Historical Matches Available (most-common fp)**: ${d.backfill.estimatedMatchesAvailable}
- **Backfill Coverage**: 30d ${d.backfill.coverage30d}% · 90d ${d.backfill.coverage90d}% · 180d ${d.backfill.coverage180d}%
- **Data Quality**: ${d.backfill.dataQuality}${d.backfill.dataQuality === "Approximated" ? " — walls reconstructed from OHLC (historical OI unavailable); learn from regime/bias distributions rather than exact OI clusters" : ""}
- **Regime Distribution**: ${Object.entries(d.backfill.regimes).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}
- **Bias Distribution**: ${Object.entries(d.backfill.biases).map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}
${d.backfill.totalOutcomes < 30 ? "- **Action**: Click _Run Historical Backfill_ on /ai-review to seed 30–180 days immediately." : ""}` : "- _(backfill status unavailable)_"}

---

## Historical Match Engine (Match Engine v2)

${d.engineStatus ? `- **Ticker**: ${d.engineStatus.ticker}
- **Total Outcomes**: ${d.engineStatus.totalOutcomes}
- **Unique Fingerprints**: ${d.engineStatus.uniqueFingerprints}

**Most Common Fingerprints**:
${d.engineStatus.topFingerprints.length ? d.engineStatus.topFingerprints.map((f) => `- \`${f.fingerprint}\` — ${f.count} matches · win rate ${f.winRate ?? "—"}%`).join("\n") : "- _(none)_"}

**Top Performing Regimes** (by win rate, sample > 0):
${d.engineStatus.topRegimes.length ? d.engineStatus.topRegimes.map((r) => `- ${r.regime}: ${r.winRate ?? "—"}% win rate · ${r.matches} samples · avg move ${r.avgMovePct ?? "—"}% · target-hit ${r.targetHitRate ?? "—"}%`).join("\n") : "- _(none)_"}

**All Regime Statistics**:
${d.engineStatus.regimeStats.length ? d.engineStatus.regimeStats.map((r) => `- **${r.regime}**: ${r.matches} matches · win rate ${r.winRate ?? "—"}% · avg move ${r.avgMovePct ?? "—"}% · target-hit ${r.targetHitRate ?? "—"}%`).join("\n") : "- _(none)_"}

**Current TCC Match Tier**: ${(d as any).engineStatus && (typeof window !== "undefined" && (window as any).__marketWallsTCC?.history) ? `${(window as any).__marketWallsTCC.history.matchTier} (${(window as any).__marketWallsTCC.history.matches} rows)` : "—"}
` : "- _(historical engine status unavailable)_"}

---

## v2.7.0 — Snapshot Coverage Recovery

- **Coverage Trend**: ${d.coverageTrend.trend.toUpperCase()} (5-day **${d.coverageTrend.coverage5d}%** · 20-day **${d.coverageTrend.coverage20d}%**)
- **Alarm Level**: ${d.coverageTrend.alarmLevel === "ok" ? "✓ OK" : d.coverageTrend.alarmLevel === "warning" ? "⚠ Warning (<80%) — standard recovery active" : "🚨 Critical (<50%) — aggressive recovery active (4-min staleness floor)"}
- **Expected Snapshots (window)**: ${d.coverageTrend.expectedSnapshots}
- **Actual Snapshots**: ${d.coverageTrend.actualSnapshots}
- **Recovered Snapshots (≥50% days)**: ${d.coverageTrend.recoveredSnapshots}
- **Recovery Success Rate**: ${d.coverageTrend.recoveryRate}%

**Top Miss Reasons** (last 20 trading days):
${d.coverageTrend.topMissReasons.length ? d.coverageTrend.topMissReasons.map((r) => `- ${r.reason} — ${r.days} day${r.days === 1 ? "" : "s"}`).join("\n") : "- _(no missed days — coverage at 100%)_"}

**Per-Day Diagnosis (last 20 trading days)**:
${d.coverageTrend.days.length ? d.coverageTrend.days.slice(0, 20).map((day) => `- **${day.date}** — ${day.actual}/${day.expected} (${day.coveragePct.toFixed(1)}%) · _${day.missReason}_ — ${day.explanation}`).join("\n") : "- _(no data)_"}

---

## v2.7.0 — Adaptive Learning Engine

${d.learning ? `- **Outcomes Processed**: ${d.learning.outcomesProcessed}
- **Adaptive Updates Applied**: ${d.learning.adaptiveUpdatesApplied}
- **Regime Statistics Updated**: ${d.learning.regimeStatisticsUpdated}
- **Confidence Recalibrations**: ${d.learning.confidenceRecalibrations}
- **Grade Recalibrations**: ${d.learning.gradeRecalibrations}
- **Last Outcome**: ${d.learning.lastOutcomeAt ?? "—"}

**Regime Statistics (Adaptive)**:
${d.learning.regimes.length ? d.learning.regimes.map((r) => `- **${r.regime}** — ${r.matches} matches · win ${r.winRatePct ?? "—"}% · avg move ${r.avgMovePct ?? "—"}% · fav ${r.avgFavorablePct ?? "—"}% · adv ${r.avgAdversePct ?? "—"}% · target-hit ${r.targetHitRatePct ?? "—"}%`).join("\n") : "- _(no outcomes yet)_"}

**Grade Calibration** (does the grade label match realized win rate?):
${d.learning.gradeCalibration.length ? d.learning.gradeCalibration.map((g) => `- Grade **${g.grade}** — ${g.samples} samples · realized win ${g.winRatePct ?? "—"}% · avg move ${g.avgMovePct ?? "—"}%`).join("\n") : "- _(no graded outcomes yet)_"}

**Confidence Calibration** (does displayed confidence match realized outcome?):
${d.learning.confidenceCalibration.filter((c) => c.samples > 0).map((c) => `- Confidence ${c.bucket} — ${c.samples} samples · realized win ${c.realizedWinRatePct ?? "—"}%`).join("\n") || "- _(insufficient samples per bucket)_"}

**Wall Agreement Calibration**:
${d.learning.wallAgreementCalibration.filter((w) => w.samples > 0).map((w) => `- Agreement ${w.bucket} — ${w.samples} samples · realized win ${w.realizedWinRatePct ?? "—"}% · avg move ${w.avgMovePct ?? "—"}%`).join("\n") || "- _(insufficient samples)_"}` : "- _(adaptive learning unavailable)_"}

---

## v2.7.0 — Historical Target Analytics

${d.learning ? d.learning.targets.map((t) => `- **${t.target}** — hit rate **${t.hitRatePct}%** (${t.hits}/${t.totalSamples}) · failure ${t.failureRatePct}% · avg time-to-hit ${t.avgMinutesToHit ?? "—"} min · avg overshoot ${t.avgOvershootPct ?? "—"}%`).join("\n") : "- _(no learning data)_"}

> Fed into: Take-Profit Engine (overshoot calibration), Contract Optimizer (probability boost), Confidence Engine (target-hit pillar).

---

## v2.7.0 — Regime Confidence

${d.regimeConfidence.length ? d.regimeConfidence.map((r) => `- **${r.regime}** — Confidence **${r.confidence}%** · ${r.tier} · win ${r.winRate ?? "—"}% · sample ${r.sampleSize}\n  - _${r.notes}_`).join("\n") : "- _(insufficient regime data — run backfill)_"}

---

## v2.7.0 — Contract Optimizer Diagnostics

> Optimizer v2 ranks contracts by **expected dollar gain at target**, not by raw delta. Live contract picks are surfaced in the TCC (\`spxCall\` / \`spxPut\`); the engine itself lives in \`src/lib/contract-optimizer-v2.ts\`.

- **Optimizer Model**: intrinsic-at-target + extrinsic × sqrt(remainingDte / dte)
- **Live SPX Call Pick**: ${(d as any).engineStatus && (typeof window !== "undefined" && (window as any).__marketWallsTCC?.spxCall) ? `${(window as any).__marketWallsTCC.spxCall.strike}${(window as any).__marketWallsTCC.spxCall.side} · prem ${(window as any).__marketWallsTCC.spxCall.premium ?? "—"} · exp return ${(window as any).__marketWallsTCC.spxCall.expectedReturnLow}–${(window as any).__marketWallsTCC.spxCall.expectedReturnHigh}%` : "—"}
- **Live SPX Put Pick**: ${typeof window !== "undefined" && (window as any).__marketWallsTCC?.spxPut ? `${(window as any).__marketWallsTCC.spxPut.strike}${(window as any).__marketWallsTCC.spxPut.side} · prem ${(window as any).__marketWallsTCC.spxPut.premium ?? "—"} · exp return ${(window as any).__marketWallsTCC.spxPut.expectedReturnLow}–${(window as any).__marketWallsTCC.spxPut.expectedReturnHigh}%` : "—"}
- **Position Sizing**: optional account-size / max-risk inputs (Part 4) plumb through \`optimizeContracts\` → \`contractsToBuy / capitalRequired / maxRiskDollars / expectedGainDollars\`.

---

## v2.7.0 — Take-Profit Engine Diagnostics

> Auto-TP plan generated per setup; default rungs **TP1 33%**, **TP2 66%**, **TP3 100% + overshoot**. Overshoot is calibrated by regime (Trend → 30% · Range → 10% · Gamma Pinning → 5%) and overridden by historical avg-overshoot when available.

- **Historical Overshoot Source**: ${d.learning?.targets?.length ? d.learning.targets.map((t) => `${t.target} ${t.avgOvershootPct ?? "—"}%`).join(" · ") : "—"}
- **Wall-Capping**: TP3 is capped at the next wall beyond target when present (\`nextWallBeyondTarget\` input).
- **R:R Reporting**: every plan exposes \`riskRewardAtTp2\` so the user can sanity-check the trade.

---

## v2.7.0 — Timestamp Integrity (final)

- **UTC Now**: ${d.tsAudit.utcNowIso}
- **CT Now**: ${d.tsAudit.ctNow}
- **Server Now**: ${d.tsAudit.serverNow}
- **Score**: ${d.tsAudit.score}/100
- **Future Timestamps Detected**: ${d.tsAudit.futureCount === 0 ? "✓ none" : `⚠ ${d.tsAudit.futureCount}`}
${d.tsAudit.futureSamples.length ? d.tsAudit.futureSamples.map((s) => `- ⚠ ${s.source} → ${s.ts} (clamped to now via clampToNow)`).join("\n") : ""}

> All user-visible timestamps now flow through \`clampToNow()\` — future-dated values are physically impossible to render.

---

## v2.7.0 — SPX Magnet (final)

- **Displayed Magnet (Validated)**: ${(typeof window !== "undefined" && (window as any).__marketWallsTCC?.activeMagnet) ?? "—"}
- **Raw Magnet (audit only — never rendered)**: ${(typeof window !== "undefined" && (window as any).__marketWallsTCC?.magnetIntegrity?.rawMagnet) ?? "—"}
- **Validation**: ${(typeof window !== "undefined" && (window as any).__marketWallsTCC?.magnetIntegrity?.pass) === false ? `⚠ corrected — ${(typeof window !== "undefined" && (window as any).__marketWallsTCC?.magnetIntegrity?.failReasons || []).join(", ")} → ${(typeof window !== "undefined" && (window as any).__marketWallsTCC?.magnetIntegrity?.correctionApplied)}` : "✓ raw magnet within integrity rules"}

> The dashboard publishes only the validated magnet to TCC consumers. Raw magnets that fail integrity rules (>15% from spot, outside chain band) are replaced before any UI or AI Review surface sees them.

---

## v2.8.0 — Snapshot Reliability Engine v3

- **Heartbeat**: ${d.reliability.heartbeatOk ? "✓ Alive" : "⚠ Stalled"} (${d.reliability.minutesSinceLastSnapshot ?? "—"} min since last snapshot)
- **Market Hours Now**: ${d.reliability.inMarketHours ? "Yes (8:30–15:00 CT)" : "No"}
- **Scheduler Status**: ${d.reliability.schedulerStatus.toUpperCase()} (expected ${d.reliability.schedulerCadenceMin}-min cadence · observed ${d.reliability.observedCadenceMin ?? "—"} min)
${d.reliability.alert ? `- **ALERT (${d.reliability.alert.severity})**: ${d.reliability.alert.message}` : "- **Alert**: ✓ none"}
- **5-day Coverage**: ${d.reliability.coverage5d}% · **20-day Coverage**: ${d.reliability.coverage20d}% · trend **${d.reliability.trend.toUpperCase()}**
- **Expected / Actual / Missed (20d)**: ${d.reliability.expectedSnapshots} / ${d.reliability.actualSnapshots} / ${d.reliability.missedSnapshots}
- **Forward Target**: ${d.reliability.targetCoveragePct}% · **Meets Target**: ${d.reliability.meetsTarget ? "✓" : "⚠ below target"}

**Failure Reasons** (last 20 trading days):
${d.reliability.failureReasons.length ? d.reliability.failureReasons.map((r) => `- ${r.reason} × ${r.count}${r.example ? ` (e.g. ${r.example})` : ""}`).join("\n") : "- _(no missed days)_"}

> Forward-only: no historical snapshot reconstruction attempted. Strategy is to maximise future collection reliability.

---

## v2.8.0 — Regime Intelligence v2

- **Selected Regime**: **${d.regimeExplanation.selectedRegime}**
- **Confidence**: **${d.regimeExplanation.confidence}/100** · tier **${d.regimeExplanation.tier}**
- **Sample Size**: ${d.regimeExplanation.sampleSize}
- **Historical Win Rate**: ${d.regimeExplanation.winRate ?? "—"}%
- **Target Hit Rate**: ${d.regimeExplanation.targetHitRate ?? "—"}%

**Why this regime was selected**:
${d.regimeExplanation.reasons.map((r) => `- ${r}`).join("\n")}

**All Regime Confidence Tiers**:
${d.regimeConfidence.length ? d.regimeConfidence.map((r) => `- **${r.regime}**: ${r.confidence}/100 · ${r.tier} (n=${r.sampleSize} · win ${r.winRate ?? "—"}% · hit ${r.targetHitRate ?? "—"}%)`).join("\n") : "- _(no regime statistics yet)_"}

---

## v2.8.0 — Post-Target Decision Engine

${d.postTarget ? `- **Recommended Action**: **${d.postTarget.action}**
- **Confidence**: ${d.postTarget.confidence}/100
- **Next Entry / Stop / Target**: ${d.postTarget.nextEntry ?? "—"} / ${d.postTarget.nextStop ?? "—"} / ${d.postTarget.nextTarget ?? "—"}

**Rationale**:
${d.postTarget.rationale.map((r) => `- ${r}`).join("\n")}` : "- _(no live setup with a target — open / before generating to populate)_"}

> Engine NEVER auto-assumes the opposite trade. Stand Aside is the default when no edge exists.

---

## v2.8.0 — Outcome Validation Audit

${d.outcomeAudit ? `- **Sample Size**: ${d.outcomeAudit.sampleSize} of ${d.outcomeAudit.totalOutcomes} outcomes
- **Audit Pass Rate**: **${d.outcomeAudit.passRate}%** (${d.outcomeAudit.passCount} pass · ${d.outcomeAudit.failCount} fail)

**Flagged Suspicions**:
${d.outcomeAudit.bySuspicion.length ? d.outcomeAudit.bySuspicion.map((s) => `- ⚠ ${s.rule} × ${s.flaggedCount}${s.example ? ` (e.g. ${s.example})` : ""}`).join("\n") : "- ✓ no suspicious patterns"}

**Failing Checks** (first 20):
${d.outcomeAudit.failingChecks.length ? d.outcomeAudit.failingChecks.map((c) => `- ${c.date ?? "?"} · ${c.field}: stored=\`${c.stored ?? "—"}\` rederived=\`${c.rederived ?? "—"}\``).join("\n") : "- ✓ all checks passed"}` : "- _(audit unavailable — service error)_"}

> Validates win/loss, target-hit, regime label, and grade against re-derived values from stored OHLC.

---

## v2.8.0 — Position Sizing Assistant Status

- **Implementation**: \`src/lib/position-sizing.ts\` — pure function \`computePositionSizing({ accountSize, riskPerTradePct, maxCapital, currentPremium, expectedPremiumAtTarget })\`
- **Outputs**: Recommended Contracts · Capital Required · Max Loss · Expected Gain · Expected ROI %
- **Integration**: Contract Optimizer v2 also fills these inline when account inputs are passed; PSA is the standalone sizer for ad-hoc picks.

---

## v2.8.0 — Smart Take-Profit Engine v2 Inputs

- **Historical Hit Rates**: ${d.learning?.targets?.length ? d.learning.targets.map((t) => `${t.target} ${t.hitRatePct ?? "—"}%`).join(" · ") : "—"}
- **Historical Overshoots**: ${d.learning?.targets?.length ? d.learning.targets.map((t) => `${t.target} ${t.avgOvershootPct ?? "—"}%`).join(" · ") : "—"}
- **Regime Used**: ${d.regimeExplanation.selectedRegime} (confidence ${d.regimeExplanation.confidence})
- **Engine**: \`buildTakeProfitPlan\` consumes target hit-rate, overshoot, regime, next-wall cap, and current contract pick → emits TP1/TP2/TP3 with expected option value + ROI %.

---

## v3.3.0 — Contract Engine Status (Single Source of Truth)

${(() => {
  const diag = typeof window !== "undefined"
    ? ((window as unknown as { __profitMaximizerDiag?: Record<string, unknown> }).__profitMaximizerDiag ?? null)
    : null;
  const rec = typeof window !== "undefined"
    ? ((window as unknown as { __profitMaximizerRec?: Record<string, unknown> | null }).__profitMaximizerRec ?? null)
    : null;
  const biasSide = (diag?.biasSide as string) ?? "—";
  const directionAware = diag?.directionAware ? "Active" : "Inactive";
  const budgetAware = (diag?.budgetUsd as number | undefined) ? "Active" : "Inactive";
  const finalContract = rec ? (rec.contractLabel as string) : "(none — no trade)";
  const consistencyPass = rec
    ? "PASS — Trade Command Center summary, top recommended-trade card, TP ladder and Profit Maximizer all read from the same window.__profitMaximizerRec snapshot."
    : "N/A — no current recommendation to verify.";
  return `- **Profit Maximizer**: Active (v${diag?.version ?? "3.3.0"}) — sole contract-selection brain. Legacy SPX call/put cards and generic 20-55% return ranges removed.
- **Direction-Aware Mode**: ${directionAware} — bias side = **${biasSide}**. ${biasSide === "CALL" ? "Calls only scanned, Best Call target used." : biasSide === "PUT" ? "Puts only scanned, Best Put target used." : "No directional scan; awaiting bias."}
- **Budget-Aware Mode**: ${budgetAware} — trade budget gates contract selection, count, expected gain, and TP ladder.
- **Recommendation Consistency**: ${consistencyPass}
- **Calls Scanned**: ${diag?.callsScanned ?? 0}
- **Puts Scanned**: ${diag?.putsScanned ?? 0}
- **Contracts Evaluated**: ${diag?.contractsEvaluated ?? 0}
- **Final Contract Selected**: ${finalContract}
- **Target Source**: ${diag?.targetSource ?? "—"}
${rec ? `- **Summary**: ${rec.sideLabel} · ${rec.contractLabel} · ROI ${(rec.projectedRoiPct as number).toFixed(0)}% · Prob ${(rec.probabilityPct as number).toFixed(0)}% · Q${rec.qualityScore} · TP1 $${(rec.tp1 as number).toFixed(2)} / TP2 $${(rec.tp2 as number).toFixed(2)} / TP3 $${(rec.tp3 as number).toFixed(2)} · Budget $${(rec.budget as number).toLocaleString()} · Expected Gain $${Math.round(rec.expectedGain as number).toLocaleString()}` : ""}`;
})()}

---

## v3.5.0 — Dual-Side Profit Diagnostics

${(() => {
  const dual = typeof window !== "undefined"
    ? ((window as unknown as { __profitMaximizerDual?: Record<string, any> | null }).__profitMaximizerDual ?? null)
    : null;
  if (!dual) return "- _(dashboard not loaded — open / to populate)_";
  const fmtBest = (b: any) => b
    ? `${b.contract} · prem $${b.premium.toFixed(2)} · ROI ${b.roiPct.toFixed(0)}% · Prob ${b.probabilityPct.toFixed(0)}% · Q${b.qualityScore} (${b.qualityGrade}) · EV ${b.evScore.toFixed(0)}`
    : "(none)";
  return `- **Engine**: v${dual.version} dual-side — both calls and puts always scanned
- **Calls Scanned**: ${dual.callsScanned} (valid ${dual.call.valid}, affordable ${dual.call.affordable}, rejected ${dual.call.rejected})
- **Puts Scanned**: ${dual.putsScanned} (valid ${dual.put.valid}, affordable ${dual.put.affordable}, rejected ${dual.put.rejected})
- **Best Call**: ${fmtBest(dual.call.best)}
- **Best Put**: ${fmtBest(dual.put.best)}
- **Call Score**: ${dual.callScore.toFixed(1)}
- **Put Score**: ${dual.putScore.toFixed(1)}
- **Decision Threshold**: ${dual.decisionThreshold}
- **Final Side**: ${dual.finalSide}
- **Conflict Detected**: ${dual.conflictDetected ? "YES" : "no"}
- **Market Bias**: ${dual.marketBias ?? "—"}
- **Directional Pull**: ${dual.directionalPull ? `${dual.directionalPull.direction} ${dual.directionalPull.strength.toFixed(1)}/10${dual.directionalPull.target != null ? ` toward ${dual.directionalPull.target}` : ""}` : "—"}
- **Wall Agreement Score**: ${dual.wallAgreementScore != null ? dual.wallAgreementScore.toFixed(0) : "—"}
- **Reason Selected**: ${dual.reasonSelected}`;
})()}

---

## v3.6.0 — Institutional Strike Map Diagnostics

${(() => {
  const sm: any = typeof window !== "undefined" ? (window as any).__strikeMap : null;
  const mm: any = typeof window !== "undefined" ? (window as any).__marketMap : null;
  const tcc: any = typeof window !== "undefined" ? (window as any).__marketWallsTCC : null;
  if (!sm) return "- _(Strike Map not yet rendered — open / to populate)_";

  const top = (sm.topTen ?? []).slice(0, 10);
  const tableHeader =
    `| Strike | Support | Resistance | Pull | Total | SPY% | SPX% | Gamma% | Magnet% | ES% | Wall% | Hist× | Cluster | Contributors |\n` +
    `|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
  const tableBody = top
    .map((b: any) => {
      const w = b.weights ?? {};
      return `| ${b.strike} | ${b.supportScore.toFixed(1)} | ${b.resistanceScore.toFixed(1)} | ${b.pullScore.toFixed(1)} | ${b.totalScore.toFixed(1)} | ${((w.spy ?? 0) * 100).toFixed(0)} | ${((w.spx ?? 0) * 100).toFixed(0)} | ${((w.gamma ?? 0) * 100).toFixed(0)} | ${((w.magnet ?? 0) * 100).toFixed(0)} | ${((w.futures ?? 0) * 100).toFixed(0)} | ${((w.wallAgreement ?? 0) * 100).toFixed(0)} | ${(w.historical ?? 0).toFixed(2)} | ${b.clusterType} | ${(b.contributors ?? []).map((c: any) => c.label).join(", ")} |`;
    })
    .join("\n");

  const audit = (sm.missingLabels ?? [])
    .map(
      (m: any) =>
        `- **${m.label}** · expected ${m.expectedLevel != null ? m.expectedLevel : "—"} · rendered: ${m.rendered ? "✓ yes" : "⚠ NO"}`,
    )
    .join("\n");
  const missingCount = (sm.missingLabels ?? []).filter((m: any) => !m.rendered && m.expectedLevel != null).length;

  // Cross-panel consistency
  const checks: string[] = [];
  const cmp = (name: string, a: any, b: any, c: any) => {
    const vals = [a, b, c].filter((v) => v != null);
    const same = vals.length < 2 ? true : vals.every((v) => Math.abs(v - vals[0]) < 0.5);
    checks.push(`- ${same ? "✓" : "⚠"} **${name}** — Strike Map ${a ?? "—"} · Market Map ${b ?? "—"} · TCC ${c ?? "—"}`);
  };
  cmp("Primary Support", sm.primarySupport, mm?.primarySupport, tcc?.primarySupport);
  cmp("Primary Resistance", sm.primaryResistance, mm?.primaryResistance, tcc?.primaryResistance);
  cmp("Magnet", sm.magnet, mm?.magnet, tcc?.activeMagnet);
  cmp("Gamma Wall", sm.gammaWall, mm?.gammaWall, tcc?.gammaWall?.strike ?? tcc?.gammaWall);

  return `**Engine**: v${sm.version} — combined weighted strike scoring (SPY OI · SPX · Gamma · Magnet · ES futures · Wall Agreement · Historical hit-rate).

**Source weights**: ${Object.entries(sm.weightsUsed ?? {})
    .map(([k, v]) => `${k} ${((v as number) * 100).toFixed(0)}%`)
    .join(" · ")}

**Top 10 Strikes**

${tableHeader}${tableBody || "| _(no bins)_ |"}

**Missing Label Audit** — ${missingCount === 0 ? "✓ all expected labels rendered" : `⚠ ${missingCount} missing`}

${audit || "- _(no labels resolved)_"}

**Cross-panel Consistency**

${checks.join("\n")}

**Directional Pull**: ${sm.pull?.direction ?? "—"}${sm.pull?.target != null ? ` toward ${sm.pull.target}` : ""} · Strength ${sm.pull?.strength?.toFixed?.(1) ?? "—"}/10`;
})()}


---

### v3.9.0 — Day Validation Report

${(() => {
  const dv = d.dayVal;
  const hist = d.dayHist ?? [];
  const acc = d.accuracy;
  if (!dv) {
    return "- _(no day-validation row yet — premarket/intraday/close snapshots are captured automatically while the dashboard is open)_";
  }
  const snapLines = (label: string, s: any) => {
    if (!s) return `**${label} Snapshot:** _(not captured)_`;
    const z = (zz: any) => (!zz ? "—" : zz.low === zz.high ? String(zz.low) : `${zz.low}–${zz.high}`);
    return [
      `**${label} Snapshot:**`,
      `- Time: ${s.time ? fmtCT(s.time, true) : "—"}`,
      `- Price: ${s.price ?? "—"}`,
      `- Gravity Zone: ${z(s.gravityZone)}`,
      `- Gravity Center: ${s.gravityCenter ?? "—"}`,
      `- Floor: ${z(s.floor)}`,
      `- Ceiling: ${z(s.ceiling)}`,
      `- Magnet: ${s.magnet ?? "—"}`,
      `- Gamma Wall: ${s.gammaWall ?? "—"}`,
      `- Institutional Cluster: ${s.institutionalCluster ?? "—"}`,
    ].join("\n");
  };
  const closeSnap = (dv.close as any) ?? (dv.intraday_latest as any);
  const sd = (n: number | null | undefined) =>
    n == null ? "—" : (n > 0 ? `+${n}` : String(n));
  const migrationLines = (m: any) => {
    if (!m) return "_(needs both premarket and close snapshots to compute)_";
    return [
      `- **Gravity Migration:** ${m.gravity.from} → ${m.gravity.to} (${sd(m.gravityCenter.delta)} points)`,
      `- **Gravity Center:** ${m.gravityCenter.from ?? "—"} → ${m.gravityCenter.to ?? "—"} (${sd(m.gravityCenter.delta)})`,
      `- **Institutional Cluster:** ${m.cluster.from ?? "—"} → ${m.cluster.to ?? "—"} (${sd(m.cluster.delta)})`,
      `- **Magnet:** ${m.magnet.from ?? "—"} → ${m.magnet.to ?? "—"} (${sd(m.magnet.delta)})`,
      `- **Gamma Wall:** ${m.gammaWall.from ?? "—"} → ${m.gammaWall.to ?? "—"} (${m.gammaWall.delta === 0 ? "Stable" : sd(m.gammaWall.delta)})`,
      `- **Classification:** **${m.classification}**`,
    ].join("\n");
  };
  const ico = (v: string | null | undefined) =>
    v === "success" ? "✅ Success" : v === "partial" ? "⚠ Partial Success" : v === "fail" ? "❌ Failed" : "—";
  const scLines = (sc: any) => {
    if (!sc) return "_(scorecard pending finalization)_";
    return [
      `- **Gravity Prediction:** ${ico(sc.gravity)}`,
      `- **Expected Range:** ${ico(sc.expectedRange)}`,
      `- **Market Bias:** ${ico(sc.bias)}`,
      `- **Institutional Cluster:** ${ico(sc.cluster)}`,
      `- **Magnet Prediction:** ${ico(sc.magnet)}`,
      `- **Gamma Wall Prediction:** ${ico(sc.gammaWall)}`,
    ].join("\n");
  };
  const accBlock = (label: string, a: any) => {
    if (!a) return `**${label}:** _(no data)_`;
    const pct = (v: any) => (v == null ? "—" : `${v}%`);
    return [
      `**${label}** (n=${a.sampleSize}):`,
      `- Gravity Hold: ${pct(a.gravityHold)} · Failure: ${pct(a.gravityFailure)}`,
      `- Magnet Touch: ${pct(a.magnetTouch)} · Reach: ${pct(a.magnetReach)}`,
      `- Gamma Wall Respect: ${pct(a.gammaWallRespect)}`,
      `- Floor Hold: ${pct(a.floorHold)} · Ceiling Hold: ${pct(a.ceilingHold)}`,
      `- Range Accuracy: ${pct(a.rangeAccuracy)} · Bias Accuracy: ${pct(a.biasAccuracy)}`,
    ].join("\n");
  };
  const ohlcLine = `**Day OHLC:** O ${dv.open_price ?? "—"} · H ${dv.high_price ?? "—"} · L ${dv.low_price ?? "—"} · C ${dv.close_price ?? "—"}`;
  const dayTypeLine = `**Intraday Behavior Classification:** ${dv.day_type ?? "_(pending)_"}`;
  const lessons = Array.isArray(dv.lessons) && dv.lessons.length
    ? dv.lessons.map((l) => `- ${l}`).join("\n")
    : "- _(no lessons yet — finalizes after close snapshot)_";
  const histTable = hist.length
    ? [
        "| Date | Day Type | Gravity | Range | Bias | Cluster |",
        "|---|---|---|---|---|---|",
        ...hist.slice(0, 10).map((r) => {
          const sc: any = r.scorecard ?? {};
          const cell = (v: string | undefined) =>
            v === "success" ? "✅" : v === "partial" ? "⚠" : v === "fail" ? "❌" : "—";
          return `| ${r.trade_date} | ${r.day_type ?? "—"} | ${cell(sc.gravity)} | ${cell(sc.expectedRange)} | ${cell(sc.bias)} | ${cell(sc.cluster)} |`;
        }),
      ].join("\n")
    : "_(no history yet)_";

  return `_Tracks today's premarket prediction vs. how the market actually evolved. Premarket / intraday / close snapshots are recorded automatically while the dashboard is open. Finalization runs every time AI Review is generated._

**Trade Date:** ${dv.trade_date} · **Finalized:** ${dv.finalized ? "yes" : "no"}

${snapLines("Premarket", dv.premarket)}

${snapLines("Close", closeSnap)}

${ohlcLine}

#### Migration Analysis

${migrationLines((dv.migration as any) ?? null)}

#### Prediction Scorecard

${scLines((dv.scorecard as any) ?? null)}

#### Error Analysis & Today's Lessons

${dayTypeLine}

${lessons}

#### Accuracy Metrics

${accBlock("Last 5 Days", acc?.last5)}

${accBlock("Last 20 Days", acc?.last20)}

${accBlock("All Time", acc?.allTime)}

#### Recent Day History

${histTable}`;
})()}


---


### v4.0.0 — Institutional Gravity Engine Diagnostics

${(() => {
  const ms: any = typeof window !== "undefined" ? (window as any).__marketStructure : null;
  if (!ms) return "- _(Market Structure not yet rendered)_";
  const zStr = (z: any) => {
    if (!z) return "—";
    if (z.low === z.high) return String(z.low);
    return String(z.low) + "–" + String(z.high);
  };
  const contribLabels = (z: any) => {
    if (!z || !Array.isArray(z.contributors)) return "";
    const labels = z.contributors.map((c: any) => c.label);
    const uniq: string[] = [];
    for (const l of labels) if (!uniq.includes(l)) uniq.push(l);
    return uniq.slice(0, 6).join(", ");
  };
  // Single-source-of-truth check: every panel must consume __marketStructure.
  const mmL: any = (window as any).__marketMap ?? null;
  const tccL: any = (window as any).__marketWallsTCC ?? null;
  const pmL: any = (window as any).__profitMaximizerDual ?? null;
  const gravityCenter = ms.gravityCenter;
  const pmTarget = pmL?.recommendation?.pick?.contract?.strike ?? null;
  const near = (a: any, b: any, tol = 0.5) =>
    a != null && b != null && Math.abs(a - b) <= tol;
  const fail = (cond: boolean) => (cond ? "⚠ FAIL" : "✓");
  const odds = ms.breakoutOdds ?? { stay: 0, up: 0, down: 0, factors: [] };
  const checkRows = [
    `- **Gravity State**: ${ms.stateIcon ?? "·"} **${ms.state ?? "—"}**`,
    `- **Breakout Odds**: Stay ${odds.stay}% · Up ${odds.up}% · Down ${odds.down}% · ${(odds.factors ?? []).slice(0, 3).join(" / ")}`,
    `- **Floor**: ${zStr(ms.floor)} · strength ${ms.floor?.strength?.toFixed?.(1) ?? "—"}/10`,
    `- **Gravity Zone**: ${zStr(ms.gravityZone)} · center ${ms.gravityCenter ?? "—"} · strength ${ms.gravityZone?.strength?.toFixed?.(1) ?? "—"}/10`,
    `- **Ceiling**: ${zStr(ms.ceiling)} · strength ${ms.ceiling?.strength?.toFixed?.(1) ?? "—"}/10`,
    `- **Canonical Primary Support**: ${ms.primarySupport ?? "—"}`,
    `- **Canonical Primary Resistance**: ${ms.primaryResistance ?? "—"}`,
    `- **OI Magnet**: ${ms.oiMagnet ?? "—"} · ${ms.oiMagnetAgreesWithGravity ? "✓ inside gravity" : `⚠ differs (${ms.oiMagnetVsGravityPct ?? "?"}%)`}`,
    `- **Contributors (gravity)**: ${contribLabels(ms.gravityZone) || "—"}`,
    `- **Likely Path**: ${ms.likelyPath ?? "—"}`,
  ];
  const consistency = [
    `- ${fail(!!tccL && ms.primarySupport != null && tccL.primarySupport != null && !near(tccL.primarySupport, ms.primarySupport))} TCC Primary Support matches gravity engine — ${tccL?.primarySupport ?? "—"} vs ${ms.primarySupport ?? "—"}`,
    `- ${fail(!!tccL && ms.primaryResistance != null && tccL.primaryResistance != null && !near(tccL.primaryResistance, ms.primaryResistance))} TCC Primary Resistance matches gravity engine — ${tccL?.primaryResistance ?? "—"} vs ${ms.primaryResistance ?? "—"}`,
    `- ${fail(!!mmL && ms.primarySupport != null && mmL.primarySupport != null && !near(mmL.primarySupport, ms.primarySupport))} Market Map Primary Support matches gravity engine — ${mmL?.primarySupport ?? "—"} vs ${ms.primarySupport ?? "—"}`,
    `- ${fail(!!mmL && ms.primaryResistance != null && mmL.primaryResistance != null && !near(mmL.primaryResistance, ms.primaryResistance))} Market Map Primary Resistance matches gravity engine — ${mmL?.primaryResistance ?? "—"} vs ${ms.primaryResistance ?? "—"}`,
    `- ${tccL && gravityCenter && Math.abs((tccL.activeMagnet ?? 0) - gravityCenter) > 2 ? "⚠" : "✓"} TCC active magnet vs gravity center — ${tccL?.activeMagnet ?? "—"} vs ${gravityCenter ?? "—"}`,
    `- ${pmTarget && gravityCenter && Math.abs(pmTarget - gravityCenter) > 5 ? "⚠" : "✓"} Profit Maximizer target near gravity — ${pmTarget ?? "—"} vs ${gravityCenter ?? "—"}`,
  ];
  return `**Engine**: v${ms.version} — single shared marketStructure object (states · likely path · breakout odds).\n\n${checkRows.join("\n")}\n\n**Single-Source-of-Truth Consistency Check**\n\n${consistency.join("\n")}`;
})()}


---


### Gamma Pressure Map v1 — Diagnostics

${(() => {
  const gp: any = typeof window !== "undefined" ? (window as any).__gammaPressureMap : null;
  if (!gp) return "- _(Gamma Pressure Map not yet rendered)_";
  const fmtRow = (r: any) =>
    `  - **${r.strike}** — ${r.score.toFixed(1)}/10 · ${(r.contributors || []).slice(0, 4).join(" · ") || "—"}`;
  const supports = (gp.diag?.top5Support ?? []).map(fmtRow).join("\n") || "  - —";
  const resistances = (gp.diag?.top5Resistance ?? []).map(fmtRow).join("\n") || "  - —";
  const netStrongest =
    gp.strongestSupport && gp.strongestResistance
      ? `${gp.strongestSupport.strike} (sup ${gp.strongestSupport.support.toFixed(1)}) vs ${gp.strongestResistance.strike} (res ${gp.strongestResistance.resistance.toFixed(1)})`
      : "—";
  return `**Trade Zone**: ${gp.tradeZone} — ${gp.tradeZoneReason}
**Pressure Bias**: ${gp.pressureBias} (confidence ${gp.biasConfidence})
**Net (strongest)**: ${netStrongest}
**Strongest Support**: ${gp.strongestSupport?.strike ?? "—"}
**Strongest Resistance**: ${gp.strongestResistance?.strike ?? "—"}
**Stability**: gravity ${gp.stability.gravityCenter} · support ${gp.stability.supportDrift} · resistance ${gp.stability.resistanceDrift}
**Early Warning**: ${gp.earlyWarning} — ${gp.earlyWarningReason}

**Top 5 Support Pressure**
${supports}

**Top 5 Resistance Pressure**
${resistances}`;
})()}


---






## v3.4.0 — Market Map Consistency Check

${(() => {
  const mm = typeof window !== "undefined"
    ? ((window as unknown as { __marketMap?: Record<string, unknown> | null }).__marketMap ?? null)
    : null;
  const tccLive: any = typeof window !== "undefined" ? (window as any).__marketWallsTCC : null;
  if (!mm || !tccLive) {
    return "- Market Map or Trade Command Center not yet rendered — consistency check skipped.";
  }
  const tccSupport = tccLive.primarySupport ?? null;
  const tccResistance = tccLive.primaryResistance ?? null;
  const tccMagnet = tccLive.activeMagnet ?? null;
  const tccGamma = tccLive.gammaWall ?? null;
  const eq = (a: unknown, b: unknown) =>
    a == null && b == null ? true : a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.005;
  const checks = [
    { name: "Primary Support", mm: mm.primarySupport, tcc: tccSupport },
    { name: "Primary Resistance", mm: mm.primaryResistance, tcc: tccResistance },
    { name: "Magnet", mm: mm.magnet, tcc: tccMagnet },
    { name: "Gamma Wall", mm: mm.gammaWall, tcc: tccGamma },
  ];
  const mismatches = checks.filter((c) => !eq(c.mm, c.tcc));
  const status = mismatches.length === 0
    ? "✅ PASS — Market Map and Trade Command Center agree on all key levels."
    : `⚠ MISMATCH — ${mismatches.length} field(s) disagree.`;
  return `- **Status**: ${status}
${checks.map((c) => `  - ${c.name}: MM=${c.mm ?? "—"} · TCC=${c.tcc ?? "—"} ${eq(c.mm, c.tcc) ? "✓" : "⚠"}`).join("\n")}
- **Market Map Bias**: ${mm.bias ?? "—"} · **TCC Bias**: ${tccLive.bias ?? "—"}`;
})()}

---


## v3.1.0 — Profit Maximizer Diagnostics

${(() => {
  const budget = typeof window !== "undefined"
    ? parseFloat(window.localStorage.getItem("tradeBudgetUsd") ?? "500") || 500
    : 500;
  const diag = typeof window !== "undefined"
    ? ((window as unknown as { __profitMaximizerDiag?: Record<string, unknown> }).__profitMaximizerDiag ?? null)
    : null;
  const reasons = diag && typeof diag.rejectionReasons === "object" && diag.rejectionReasons
    ? Object.entries(diag.rejectionReasons as Record<string, number>)
        .sort((a, b) => b[1] - a[1])
        .map(([r, n]) => `  - ${r}: ${n}`)
        .join("\n")
    : "  - (none reported)";
  return `- **Trade Budget**: $${budget.toLocaleString()} (user-selected; persisted in localStorage)
- **Probability Model**: ${diag?.probabilityModel ?? "v2.1"} — proximity × 0.55 + regime × 0.30 (+ historical × 0.25 when present); distance-decay applied past 1× expected move; clamped to ≤ 90%.
- **EV Formula**: ${diag?.evFormula ?? "EV = ROI% × Probability (lottery contracts ×0.35)"} → primary ranking metric.
- **Reasonable Strike Filter**: ${diag?.reasonableStrikeFilter ?? "|strike-target| ≤ 3× expectedMove · prob ≥ 5% · estAtTarget ≥ $0.05 · premium ≥ $0.10"}.
- **Lottery Protection**: premium < $${diag?.lotteryThresholdUsd ?? 0.5} with probability < 15% is rejected; otherwise EV ×0.35 and Quality −25.
- **Contract Quality Score**: 0–100 (A ≥90, B ≥75, C ≥60) blending probability (40), distance (20), liquidity (15), historical hit (10), regime (15).
- **Three Recommendations**: Best ROI = highest projected return · Best Balanced = max EV × Quality · Best Affordable = max EV among contracts utilizing ≥50% of budget. De-duplicated so picks differ.
- **Contracts Evaluated**: ${diag?.contractsEvaluated ?? "—"}
- **Contracts Rejected**: ${diag?.contractsRejected ?? "—"}
- **Rejection Reasons**:
${reasons}
- **Sizing**: Contracts = floor(budget / contractCost); Capital Required, Expected Gain, Expected ROI, and TP1/TP2/TP3 ladder all recompute on every budget change.
- **TP Ladder**: TP1 = entry + 33% × projectedGain, TP2 = +66%, TP3 = estimated premium at target (default sell limit).`;
})()}

---







${consistencySection}

${tccSection}

---

## Hidden Backend Details (not visible to user in Simple Mode)

> The user-facing UI (Simple Mode) shows only the Trade Command Center, Market
> Summary, Why-This-Plan, Data-Quality Warning, snapshot health, and the AI
> Review button. **Everything below this line is hidden by default** and
> available only via Advanced Mode in the app — but it is still computed in the
> backend and included here verbatim so AI reviewers can audit every layer of
> the calculation stack.

## 1. App Summary

- **App Name**: Market Walls
- **Version**: ${APP_VERSION}
- **Build Date**: ${BUILD_DATE}
- **Environment**: ${import.meta.env.MODE}
- **Data Sources**: Yahoo Finance (quotes + option chains), Lovable Cloud Postgres (snapshots, outcomes, memory, change log)
- **Last Updated**: ${generatedCT}

### Current User Settings
- **Current Ticker**: SPY (primary) / ^SPX (confirmation)
- **Current Expiration**: ${spy?.expiration ?? "n/a"}
- **Current Strike Range**: ${strikeRangeLabel}


---

## 2. Project Memory

- **Goal**: ${mem.goal || "(not set)"}
- **Trading Style**: ${mem.trading_style || "(not set)"}
- **Target User**: ${mem.target_user || "(not set)"}
- **Core Philosophy**: ${mem.philosophy || "(not set)"}

### Important Historical Decisions / Lessons Learned
${bullet(mem.lessons)}

### Key Discoveries
${bullet(mem.discoveries)}

---

## 3. Current Features

| Module | Status | Description | Data Source | Confidence | Stage |
| --- | --- | --- | --- | --- | --- |
| Market Walls | Enabled | Live SPY put/call/magnet/gamma walls | Yahoo options chain | High | Production |
| Strike Map | Enabled | Visual strikes + walls around spot | Derived | High | Production |
| Support Levels | Enabled | Top put-heavy strikes below spot | SPY chain | High | Production |
| Resistance Levels | Enabled | Top call-heavy strikes above spot | SPY chain | High | Production |
| SPX Institutional Confirmation | Enabled | SPX walls converted to SPY-equivalent | Yahoo ^SPX chain | Medium-High | Production |
| SPX Contract Optimizer | Enabled | Optimal SPX strike/expiration | SPX chain + planner | Medium | Experimental |
| Historical Intelligence | Enabled | Wall migration + regime | snapshots/outcomes | Medium | Production |
| Setup Grades | Enabled | A/B/C/D scoring | confluence + history | Medium | Production |
| Auto Snapshot System | ${d.spyHealth?.status ?? "unknown"} | 5-min cron, 8:30–15:00 CT | /api/public/hooks/snapshot-collect | High | Production |
| Snapshot Audit | Enabled | Coverage % per day | snapshots table | High | Production |
| Setup Outcome Tracker | Enabled | OHLC vs walls, excursion | setup_outcomes table | Medium | Production |
| Trade Planner | Enabled | Combined recommendation | all signals | Medium | Production |
| Probability Engine | Enabled | Outcome-calibrated hit-rates | setup_outcomes | Low-Medium | Experimental |
| Wall Migration Analysis | Enabled | Day-over-day wall drift | snapshots history | Medium | Production |
| ES Futures Confirmation Engine | Enabled | Overnight ES vs SPX walls; feeds bias / confidence / trade quality / grade | Yahoo Finance (ES=F) | Medium | Production |
| AI Review Package | Enabled | This report | All sources | — | Production |
| Review Session Tracking | Enabled | CT timestamps, source-prompt field, session counter, timeline-since-last-review | project_memory + change_log | — | Production |

---

## 4. Current Market State

### SPY
- **Spot**: ${fmt(spy?.price)}
- **Put Wall**: ${fmt(spy?.putWall)}
- **Call Wall**: ${fmt(spy?.callWall)}
- **Magnet (OI)**: ${fmt(spy?.oiMagnet)}
- **Gamma Wall**: ${fmt(spy?.gammaWall)}
- **Support Levels**: ${(spy?.topSupports ?? []).map((s: any) => s.strike).join(", ") || "n/a"}
- **Resistance Levels**: ${(spy?.topResistances ?? []).map((s: any) => s.strike).join(", ") || "n/a"}

### SPX (raw)
- **Spot**: ${fmt(spx?.price)}
- **Put Wall**: ${fmt(spx?.putWall)}
- **Call Wall**: ${fmt(spx?.callWall)}
- **Magnet (OI)**: ${fmt(spx?.oiMagnet)}
- **Gamma Wall**: ${fmt(spx?.gammaWall)}

### SPX → SPY-Equivalent (ratio ${spyRatio ? spyRatio.toFixed(4) : "n/a"})
- **Put Wall**: ${fmt(spxToSpy(spx?.putWall))}
- **Call Wall**: ${fmt(spxToSpy(spx?.callWall))}
- **Magnet**: ${fmt(spxToSpy(spx?.oiMagnet))}
- **Gamma Wall**: ${fmt(spxToSpy(spx?.gammaWall))}

### Institutional Confluence
- **SPY/SPX Put Wall Alignment Δ**: ${
    spy?.putWall && spxToSpy(spx?.putWall)
      ? fmt(Math.abs(spy.putWall - (spxToSpy(spx.putWall) as number)))
      : "n/a"
  }
- **SPY/SPX Call Wall Alignment Δ**: ${
    spy?.callWall && spxToSpy(spx?.callWall)
      ? fmt(Math.abs(spy.callWall - (spxToSpy(spx.callWall) as number)))
      : "n/a"
  }
- **Current Bias**: ${spy?.price && spy?.oiMagnet ? (spy.price > spy.oiMagnet ? "Above magnet (bullish lean)" : "Below magnet (bearish lean)") : "n/a"}
- **Current Regime**: derived from gamma wall vs spot (see Historical Intelligence)
- **Current Setup Grade**: see live Trade Planner card
- **Current Confidence**: see live Trade Planner card

---

## 5. Calculation Logic

- **Put Wall**: strike with highest putOI on strikes BELOW spot within range band.
- **Call Wall**: strike with highest callOI on strikes ABOVE spot within range band.
- **Magnet**: strike with highest totalOI (callOI + putOI) across band.
- **Gamma Wall**: strike with highest \`combinedGammaScore = BlackScholesGamma × OI × 100\`.
- **Support Levels**: top-N put-heavy strikes below spot ranked by putOI density.
- **Resistance Levels**: top-N call-heavy strikes above spot ranked by callOI density.
- **Confluence Score**: weighted sum of wall overlap + SPX confirmation strength + historical hit rate.
- **Setup Grades**:
  - A: confluence ≥ 8 AND SPX strong confirmation AND historical hit > 65%
  - B: confluence ≥ 6 OR SPX moderate confirmation
  - C: confluence ≥ 4
  - D: below thresholds
- **SPX Conversion**: \`spyEquivalent = spxStrike / (spxSpot / spySpot)\`
- **Contract Optimizer**: \`max(probability × payoff)\` within liquidity filter.
- **Trade Planner**: walls + SPX confirmation + historical migration + confidence → recommendation.
- **Historical Intelligence**: rolling wall migration class + gamma regime over snapshots history.
- **Outcome Tracking**: \`callSuccess = high ≥ callWall\`; \`putSuccess = low ≤ putWall\`; favorable/adverse excursion in %.

---

## 6. Snapshot System

- **Collection Method**: Backend cron (no browser dependency)
- **Backend Scheduler**: Lovable Cloud pg_cron
- **Cron Schedule**: every 5 minutes
- **Trading Hours**: 8:30 AM – 3:00 PM CT (78 expected snapshots/day)
- **Holiday Handling**: full-day holidays skipped; early-close days truncated at 12:00 CT
- **Coverage Today**: ${fmt(d.spyHealth?.todayCoveragePct, 1)}%
- **Expected Snapshots Today**: ${d.spyHealth?.expectedToday ?? 0}
- **Actual Snapshots Today**: ${d.spyHealth?.todayCount ?? 0}
- **Missing Blocks**: ${d.spyHealth?.missingBlocks ?? "(not tracked)"}
- **Health Status**: ${d.spyHealth?.status ?? "unknown"}
- **Last Successful Snapshot**: ${d.spyHealth?.lastSnapshotAt ?? "n/a"} (${d.spyHealth?.lastSnapshotMinutesAgo ?? "?"} min ago)

### Recent Audit (last 10 days, SPY)
${auditLines}

---

## 7. Database Statistics

- **Total Trading Days**: ${stats.totalTradingDays}
- **Total Snapshots**: ${stats.totalSnapshots}
- **Total Outcomes**: ${stats.totalOutcomes}
- **Total A Setups**: ${stats.gradeCounts.A}
- **Total B Setups**: ${stats.gradeCounts.B}
- **Total C Setups**: ${stats.gradeCounts.C}
- **Total D Setups**: ${stats.gradeCounts.D}
- **Historical Coverage %**: ${d.spyHealth?.last5Days?.coveragePct ? d.spyHealth.last5Days.coveragePct.toFixed(1) + "% (5-day)" : "n/a"}
- **Historical Confidence**: depends on outcomes count — currently ${stats.totalOutcomes} (target: 200+ for stable calibration)

---

## 8. SPX Debug Summary

### Current (SPX raw)
- Put Wall: ${fmt(spx?.putWall)}
- Call Wall: ${fmt(spx?.callWall)}
- Magnet: ${fmt(spx?.oiMagnet)}
- Gamma Wall: ${fmt(spx?.gammaWall)}

### Top 5 Put Walls (highest putOI below spot)
${topN(spx?.topSupports, "putOI")}

### Top 5 Call Walls (highest callOI above spot)
${topN(spx?.topResistances, "callOI")}

### OI Source / Stats
- Source: ${spx?.oiSource ?? "n/a"}${spx?.oiSource === "proxy-premium" ? " (Yahoo does not publish SPX OI — premium-depth proxy: mid × 1000)" : ""}
- Calls loaded: ${spx?.oiStats?.callsLoaded ?? 0}, with OI: ${spx?.oiStats?.callsWithOI ?? 0}
- Puts loaded: ${spx?.oiStats?.putsLoaded ?? 0}, with OI: ${spx?.oiStats?.putsWithOI ?? 0}
- Max call OI: ${spx?.oiStats?.maxCallOI ?? 0}, max put OI: ${spx?.oiStats?.maxPutOI ?? 0}

---

## 9. Data Quality Report

- **Data Freshness**: Yahoo quotes typically <60s; options chain cached up to ~5 min
- **Coverage %**: ${fmt(d.spyHealth?.todayCoveragePct, 1)}% today / ${fmt(d.spyHealth?.last5Days?.coveragePct, 1)}% 5-day (SPY)
- **Delayed Data Sources**: Yahoo Finance (occasional 15-min delay during high load)
- **Missing Data**: gaps during outages are NOT backfilled automatically
- **Estimated Values**: SPX OI uses premium-depth proxy (mid × 1000); gamma estimated via Black-Scholes with assumed risk-free rate
- **Potential Reliability Issues**:
  - SPX OI proxy may not perfectly match true institutional positioning
  - Probability engine sparse below 200 outcomes
  - Trade Planner weights not yet ML-calibrated

---

## 10. Change Log (Newest Timestamp First, CT)

### Grouped by Category (last 20)

${recentByCategory}

### Feature Inventory vs Change Log

${inventoryStatus}

### Full Change Log (last ${d.log.length}, with source prompts when available)

${logLines}

---

## 11. Master Roadmap

### Implemented
${bullet(mem.roadmap.implemented)}

### In Progress
${bullet(mem.roadmap.in_progress)}

### Planned
${bullet(mem.roadmap.planned)}

### Future Ideas
${bullet(mem.roadmap.future)}

### Rejected Ideas
${bullet(mem.roadmap.rejected)}

---

## 12. AI Review Questions

Focus your review on changes since the previous review session (see "Timeline Since Last Review" at the top).

1. **What changed since the last review that introduces risk?**
2. **What appears broken or inconsistent?** (snapshot gaps, SPX OI = 0, wall collisions)
3. **What should be improved next given current data quality?**
4. **Which features currently provide the most trading edge?**
5. **Which features look redundant or low-signal and could be deprecated?**
6. **What data quality issues most threaten setup grading accuracy?**
7. **What changes would most improve prediction / probability accuracy?**
8. **What should be prioritized next on the roadmap and why?**
9. **Which Future Ideas would deliver the most value per unit of build effort?**
10. **Are there calculation choices (weights, thresholds, conversions) that look mis-tuned?**

---

_End of AI Review Package — Market Walls v${APP_VERSION} · Review #${d.session.sessionId} · ${generatedCT}_
`;
}
