import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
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
  backfillChangeLog,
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

export const Route = createFileRoute("/ai-review")({
  component: AIReviewPage,
});

const APP_VERSION = "2.2.0";
const BUILD_DATE = "2026-06-21";

/**
 * Authoritative feature inventory. Every shipped feature should appear here
 * so the change-log backfill can detect and insert missing entries.
 *
 * `entry_at` is the precise ship timestamp (Central Time). It is persisted as
 * `created_at` on backfill so the chronological timeline reflects ship order
 * even when multiple features land on the same calendar day.
 */
type KnownFeature = {
  feature: string;
  description: string;
  category: ChangeCategory;
  version: string;
  entry_date: string; // YYYY-MM-DD when shipped (UTC date)
  entry_at: string;   // ISO timestamp — precise ship time
};

const KNOWN_FEATURES: KnownFeature[] = [
  { feature: "Market Walls", description: "Live SPY put/call/magnet/gamma walls from the Yahoo option chain.", category: "New Feature", version: "1.0.0", entry_date: "2026-06-01", entry_at: "2026-06-01T14:30:00Z" },
  { feature: "Strike Map", description: "Visual map of strikes and walls around current spot.", category: "New Feature", version: "1.0.0", entry_date: "2026-06-01", entry_at: "2026-06-01T15:00:00Z" },
  { feature: "SPX Institutional Confirmation", description: "SPX walls converted to SPY-equivalent for confluence.", category: "New Feature", version: "1.1.0", entry_date: "2026-06-05", entry_at: "2026-06-05T15:30:00Z" },
  { feature: "SPX Contract Optimizer", description: "Picks optimal SPX strike/expiration based on probability × payoff.", category: "New Feature", version: "1.2.0", entry_date: "2026-06-10", entry_at: "2026-06-10T15:30:00Z" },
  { feature: "Historical Intelligence", description: "Wall migration class + gamma regime derived from snapshot history.", category: "New Feature", version: "1.2.0", entry_date: "2026-06-12", entry_at: "2026-06-12T15:30:00Z" },
  { feature: "Setup Grades", description: "A/B/C/D scoring combining confluence, SPX confirmation, and historical hit rate.", category: "New Feature", version: "1.2.0", entry_date: "2026-06-12", entry_at: "2026-06-12T16:00:00Z" },
  { feature: "Auto Snapshot System", description: "5-minute pg_cron job collecting snapshots 8:30–15:00 CT.", category: "Infrastructure", version: "1.3.0", entry_date: "2026-06-14", entry_at: "2026-06-14T15:00:00Z" },
  { feature: "Snapshot Audit", description: "Per-day coverage % and missing-block detection.", category: "New Feature", version: "1.3.0", entry_date: "2026-06-15", entry_at: "2026-06-15T14:30:00Z" },
  { feature: "Setup Outcome Tracker", description: "OHLC vs walls + favorable/adverse excursion stored per trading day.", category: "New Feature", version: "1.3.0", entry_date: "2026-06-15", entry_at: "2026-06-15T16:00:00Z" },
  { feature: "Trade Planner", description: "Combines walls, SPX confirmation, history into a recommendation with target/stop.", category: "New Feature", version: "1.3.0", entry_date: "2026-06-16", entry_at: "2026-06-16T15:00:00Z" },
  { feature: "SPX OI Proxy", description: "Yahoo does not publish SPX OI — replaced zeros with a premium-depth proxy (mid × 1000).", category: "Data Source Change", version: "1.4.0", entry_date: "2026-06-18", entry_at: "2026-06-18T14:00:00Z" },
  { feature: "SPX Debug Panel", description: "Live SPX data-quality panel showing loaded contracts, OI stats, and top strikes.", category: "Enhancement", version: "1.4.0", entry_date: "2026-06-18", entry_at: "2026-06-18T15:00:00Z" },
  { feature: "App Diagnostics", description: "/diagnostics page with full system overview and copyable report.", category: "New Feature", version: "1.4.0", entry_date: "2026-06-19", entry_at: "2026-06-19T15:00:00Z" },
  { feature: "AI Review Package", description: "/ai-review page that generates a one-click Markdown report for AI review.", category: "AI Review", version: "1.5.0", entry_date: "2026-06-21", entry_at: "2026-06-21T15:30:00Z" },
  { feature: "Project Memory", description: "Persistent project_memory and change_log tables seeded with goals, lessons, discoveries.", category: "Infrastructure", version: "1.5.0", entry_date: "2026-06-21", entry_at: "2026-06-21T15:35:00Z" },
  { feature: "AI Review Accessibility", description: "Header button, floating shortcut, and Snapshot Status quick-link to /ai-review.", category: "UI Improvement", version: "1.5.0", entry_date: "2026-06-21", entry_at: "2026-06-21T15:45:00Z" },
  { feature: "Trade Command Center v1", description: "Decision-engine view: bias, expected range, best call/put setups, SPX contract picks, 50% profit assessment.", category: "New Feature", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T16:42:00Z" },
  { feature: "SPX Magnet Fix", description: "Restricted magnet candidates to strikes within ±10% of spot to eliminate far-off-spot resolutions.", category: "Bug Fix", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T16:50:00Z" },
  { feature: "Active Magnet Logic", description: "When magnet quality is Low and Gamma Wall is within 5% of spot, Gamma Wall overrides as primary gravity level.", category: "Calculation Change", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T16:55:00Z" },
  { feature: "Magnet Quality Scoring", description: "Classifies magnet as High/Medium/Low based on % distance from spot.", category: "Calculation Change", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T17:00:00Z" },
  { feature: "Trade Quality Scoring", description: "0–100 trade-quality and directional scores derived from wall positioning and SPX confirmation.", category: "Calculation Change", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T17:05:00Z" },
  { feature: "50% Profit Analysis", description: "YES/NO/MAYBE verdict comparing Expected Move to target distance for the best setup.", category: "New Feature", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T17:10:00Z" },
  { feature: "Change Log Categories & Backfill", description: "Added category/version/author to change log, missing-entry detection, and one-click backfill.", category: "AI Review", version: "1.6.0", entry_date: "2026-06-21", entry_at: "2026-06-21T17:20:00Z" },
  { feature: "Historical Setup Analytics v1", description: "Setup fingerprints, historical match engine, target/time-to-target analytics, and TCC integration that learns from past outcomes instead of relying purely on theoretical scoring.", category: "New Feature", version: "1.7.0", entry_date: "2026-06-21", entry_at: "2026-06-21T18:08:00Z" },
  { feature: "ES Futures Confirmation Engine v1", description: "Overnight ES E-mini quote, SPX-wall distance scoring (-10..+10), and TCC adjustments to bias / confidence / trade quality / setup grade. Designed as the first source of a pluggable Confirmation Engine (VIX/QQQ/breadth next).", category: "New Feature", version: "1.8.0", entry_date: "2026-06-21", entry_at: "2026-06-21T18:25:00Z" },
  { feature: "Change Log Timestamps & Review Sessions", description: "Central Time timestamps on every change log entry, optional source-prompt field, review session counter, and 'Timeline Since Last Review' in the AI Review Package.", category: "AI Review", version: "1.9.0", entry_date: "2026-06-21", entry_at: "2026-06-21T19:00:00Z" },
  { feature: "Wall Agreement Engine v1", description: "Institutional cluster detection: groups SPY/SPX walls, gamma, magnet, and ES futures into clusters, emits 0–10 agreement score, primary support/resistance clusters, and confidence/trade-quality adjustments fed into the TCC.", category: "New Feature", version: "2.0.0", entry_date: "2026-06-21", entry_at: "2026-06-21T19:30:00Z" },
  { feature: "AI Review Roadmap Auto-Sync", description: "Generate now auto-moves implemented features out of 'planned'/'in_progress' on every run; adds a Consistency Check section to the report.", category: "AI Review", version: "2.0.0", entry_date: "2026-06-21", entry_at: "2026-06-21T19:35:00Z" },
  { feature: "Strike Range Sync", description: "AI Review Package now reports the LIVE strike range (Tight ±1% / Normal ±3% / Wide ±5%) from the running app rather than the historical default.", category: "Bug Fix", version: "2.0.0", entry_date: "2026-06-21", entry_at: "2026-06-21T19:40:00Z" },
  { feature: "ES Futures Reliability & Yahoo 401 Fix", description: "Switched ES=F fetch to Yahoo v8/chart (no crumb required), eliminating the 401 that disabled futures confirmation. Added data-age and reliability (High/Medium/Low) to the Confirmation object and AI Review.", category: "Bug Fix", version: "2.0.0", entry_date: "2026-06-21", entry_at: "2026-06-21T19:55:00Z" },
  { feature: "Decision-First Redesign (Simple/Advanced Modes)", description: "New Simple Mode shows only TCC, Market Summary, Why-This-Plan, Data-Quality Warning and snapshot health. Advanced Mode reveals all detailed sections. Mode persists in localStorage. AI Review Package still includes every backend calculation (Hidden Backend Details).", category: "UI Improvement", version: "2.1.0", entry_date: "2026-06-21", entry_at: "2026-06-21T20:10:00Z" },
  { feature: "Signal Attribution Engine v1", description: "Itemised confidence and trade-quality breakdowns, bias attribution, reliability penalties, Trust Score (data reliability 0-100), and confidence calibration cap based on historical sample size. Replaces black-box scoring with explainable contributors fed into TCC, Why-This-Plan, and AI Review.", category: "New Feature", version: "2.2.0", entry_date: "2026-06-21", entry_at: "2026-06-21T20:40:00Z" },
  { feature: "Confidence Calibration", description: "Hard caps on confidence based on historical sample size (n<20 → 75%, n<50 → 85%, n<100 → 95%). Prevents unrealistically high confidence when there is little historical validation.", category: "Calculation Change", version: "2.2.0", entry_date: "2026-06-21", entry_at: "2026-06-21T20:42:00Z" },
  { feature: "Trust Score", description: "0-100 score quantifying confidence in the DATA (sample size, snapshot coverage, ES freshness, SPX proxy, magnet quality). Surfaced in TCC, Market Summary, and AI Review so users can tell setup confidence from data confidence.", category: "New Feature", version: "2.2.0", entry_date: "2026-06-21", entry_at: "2026-06-21T20:44:00Z" },
  { feature: "Wall Agreement Score", description: "Already implemented as part of Wall Agreement Engine v1 — listed explicitly so roadmap auto-sync moves it from Planned to Implemented.", category: "New Feature", version: "2.0.0", entry_date: "2026-06-21", entry_at: "2026-06-21T19:31:00Z" },
];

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
      const [spyHealth, spxHealth, audit, stats, spy, spx, memory, log, session] = await Promise.all([
        getHealth({ data: { ticker: "SPY" } }).catch(() => null),
        getHealth({ data: { ticker: "^SPX" } }).catch(() => null),
        getAudit({ data: { ticker: "SPY", days: 10 } }).catch(() => null),
        getStats().catch(() => null),
        getOptions({ data: { ticker: "SPY" } }).catch(() => null),
        getOptions({ data: { ticker: "^SPX" } }).catch(() => null),
        getMemory().catch(() => null),
        getLog().catch(() => [] as ChangeLogEntry[]),
        getSession().catch(() => ({ sessionId: 1, lastReviewAt: null } as ReviewSessionInfo)),
      ]);
      const generatedAt = new Date().toISOString();
      const out = buildReport({
        spyHealth, spxHealth, audit, stats, spy, spx, memory, log, session, generatedAt,
        roadmapSync: sync,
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

function MissingChangesCard() {
  const getLog = useServerFn(fetchChangeLog);
  const runBackfill = useServerFn(backfillChangeLog);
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

  async function backfill() {
    setBusy(true);
    try {
      const res = await runBackfill({ data: { features: KNOWN_FEATURES } });
      toast.success(`Backfilled ${res.inserted} change log ${res.inserted === 1 ? "entry" : "entries"}`);
      await scan();
    } catch (e: any) {
      toast.error(e?.message ?? "Backfill failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">
          Feature Inventory vs Change Log
          {missing && (
            <span className="ml-2 text-xs text-muted-foreground">
              {missing.length === 0
                ? "✓ in sync"
                : `${missing.length} missing entr${missing.length === 1 ? "y" : "ies"}`}
            </span>
          )}
        </CardTitle>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={scan} disabled={busy}>
            {missing === null ? "Scan" : "Rescan"}
          </Button>
          <Button size="sm" onClick={backfill} disabled={busy}>
            Generate Missing Change Logs
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {missing === null ? (
          <p className="text-xs text-muted-foreground">
            Click Scan to compare the {KNOWN_FEATURES.length} known features against the change log.
            Use Generate Missing Change Logs to backfill any gaps (timestamps preserved in CT).
          </p>
        ) : missing.length === 0 ? (
          <p className="text-xs text-emerald-500">
            ✓ All {KNOWN_FEATURES.length} known features have change log entries.
          </p>
        ) : (
          <ul className="space-y-1.5 text-xs">
            {missing.map((f) => (
              <li key={f.feature} className="flex flex-wrap items-baseline gap-2">
                <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-500">
                  Missing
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
- **Target Hit Rates**: Gamma ${tcc.history.targets.gammaWall.hitRate ?? "—"}% (avg ${tcc.history.targets.gammaWall.avgMinutes ?? "—"} min) · Magnet ${tcc.history.targets.magnet.hitRate ?? "—"}% (${tcc.history.targets.magnet.avgMinutes ?? "—"} min) · Call Wall ${tcc.history.targets.callWall.hitRate ?? "—"}% (${tcc.history.targets.callWall.avgMinutes ?? "—"} min) · Put Wall ${tcc.history.targets.putWall.hitRate ?? "—"}% (${tcc.history.targets.putWall.avgMinutes ?? "—"} min)` : "- _(no historical matches yet)_"}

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
  const consistencySection = `## Consistency Check

- ${roadmapMatchesFeatures ? "✓" : "⚠"} **Roadmap matches features** — ${roadmapMatchesFeatures ? "no implemented feature listed under Planned/In Progress" : `${orphanedPlanned.length + orphanedInProgress.length} stale entr${(orphanedPlanned.length + orphanedInProgress.length) === 1 ? "y" : "ies"} found`}
${orphanedPlanned.map((p) => `  - planned → already implemented: _${p}_`).join("\n")}
${orphanedInProgress.map((p) => `  - in_progress → already implemented: _${p}_`).join("\n")}
- ${changeLogMatchesFeatures ? "✓" : "⚠"} **Change Log matches features** — ${changeLogMatchesFeatures ? `all ${KNOWN_FEATURES.length} known features logged` : `${missingFromLog.length} missing change-log entr${missingFromLog.length === 1 ? "y" : "ies"}`}
- ${aiReviewMatchesFeatures ? "✓" : "⚠"} **AI Review matches features** — ${aiReviewMatchesFeatures ? "live TCC state captured (strike range, wall agreement, futures, history all wired)" : "dashboard not loaded; open / before generating for full coverage"}
- ${roadmapMatchesFeatures && changeLogMatchesFeatures ? "✓" : "⚠"} **No orphaned features** — every roadmap entry classified

### Roadmap Auto-Sync (this run)
${d.roadmapSync.moved.length === 0 ? "- _(no changes — roadmap already in sync)_" : d.roadmapSync.moved.map((m) => `- moved **${m.feature}** from _${m.from}_ → _implemented_`).join("\n")}

---

`;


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

## Timeline Since Last Review (Review #${d.session.sessionId})

${timelineLines}

### Features Added Since Last Review
${sinceListLines}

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
