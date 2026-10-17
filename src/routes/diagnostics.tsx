import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { createServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { fetchSnapshotHealth, fetchSnapshotAudit } from "@/lib/snapshot-health.functions";

export const Route = createFileRoute("/diagnostics")({
  head: () => ({ meta: [
    { title: "Diagnostics — Net GEX Monitor" },
    { name: "description", content: "Market-data and snapshot diagnostics for Net GEX Monitor." },
    { property: "og:title", content: "Diagnostics — Net GEX Monitor" },
    { property: "og:description", content: "Market-data and snapshot diagnostics for Net GEX Monitor." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: DiagnosticsPage,
});

const APP_VERSION = "1.4.0";
const BUILD_DATE = "2026-06-21";

export const fetchDbStats = createServerFn({ method: "GET" }).handler(async () => {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [snapsRes, outcomesRes, gradesRes] = await Promise.all([
    supabaseAdmin.from("snapshots").select("ticker", { count: "exact", head: true }),
    supabaseAdmin.from("setup_outcomes").select("id", { count: "exact", head: true }),
    supabaseAdmin.from("setup_outcomes").select("call_grade,put_grade,trade_date"),
  ]);
  const grades = gradesRes.data ?? [];
  const counts = { A: 0, B: 0, C: 0, D: 0 } as Record<string, number>;
  const days = new Set<string>();
  for (const r of grades) {
    if (r.trade_date) days.add(r.trade_date as string);
    for (const g of [r.call_grade, r.put_grade]) {
      if (g && counts[g] !== undefined) counts[g]++;
    }
  }
  return {
    totalSnapshots: snapsRes.count ?? 0,
    totalOutcomes: outcomesRes.count ?? 0,
    totalTradingDays: days.size,
    gradeCounts: counts,
  };
});

function DiagnosticsPage() {
  const [report, setReport] = useState("");
  const [busy, setBusy] = useState(false);
  const getHealth = useServerFn(fetchSnapshotHealth);
  const getAudit = useServerFn(fetchSnapshotAudit);
  const getStats = useServerFn(fetchDbStats);

  async function generate() {
    setBusy(true);
    try {
      const [spy, spx, audit, stats] = await Promise.all([
        getHealth({ data: { ticker: "SPY" } }).catch(() => null),
        getHealth({ data: { ticker: "^SPX" } }).catch(() => null),
        getAudit({ data: { ticker: "SPY", days: 10 } }).catch(() => null),
        getStats().catch(() => null),
      ]);

      const md = buildReport({ spy, spx, audit, stats });
      setReport(md);
      toast.success("Report generated");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed");
    } finally {
      setBusy(false);
    }
  }

  function copyReport() {
    if (!report) return;
    navigator.clipboard.writeText(report);
    toast.success("Copied to clipboard");
  }

  return (
    <div className="container mx-auto max-w-4xl space-y-4 p-4">
      <Card>
        <CardHeader>
          <CardTitle>System Overview / App Diagnostics</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Generate a complete, copyable Markdown report of the Market Walls app — features, formulas,
            snapshot health, database stats, and known limitations. Paste into ChatGPT for review.
          </p>
          <div className="flex gap-2">
            <Button onClick={generate} disabled={busy}>
              {busy ? "Generating…" : "Generate Full App Report"}
            </Button>
            <Button variant="outline" onClick={copyReport} disabled={!report}>
              Copy Report
            </Button>
          </div>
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
    </div>
  );
}

function buildReport(d: {
  spy: any;
  spx: any;
  audit: any;
  stats: any;
}): string {
  const now = new Date().toISOString();
  const spy = d.spy;
  const spx = d.spx;
  const stats = d.stats ?? { totalSnapshots: 0, totalOutcomes: 0, totalTradingDays: 0, gradeCounts: { A: 0, B: 0, C: 0, D: 0 } };
  const audit = d.audit;

  const auditLines = (audit?.days ?? [])
    .map(
      (r: any) =>
        `  - ${r.date}: ${r.actual}/${r.expected} (${r.coveragePct.toFixed(1)}%) — ${r.health}${r.isHoliday ? " (holiday)" : ""}`,
    )
    .join("\n");

  return `# Market Walls — Full App Report

Generated: ${now}

## Market Walls Version
- App version: ${APP_VERSION}
- Build date: ${BUILD_DATE}
- Environment: ${import.meta.env.MODE}
- Data providers: Yahoo Finance (quotes + option chains), Lovable Cloud (Postgres for snapshots/outcomes)

## Core Features

### Market Walls
- Status: Enabled
- Description: Live institutional support/resistance derived from SPY options open interest and gamma exposure.
- Data source: Yahoo Finance options chain (cached in options_cache)
- Last update: real-time on refresh / 5-min auto snapshot

### Strike Map
- Status: Enabled
- Description: Visual chart of strikes, walls, magnet, and SPX-confirmed levels around current spot.
- Data source: Derived from SPY + SPX option chain
- Last update: per refresh

### SPX Institutional Confirmation
- Status: Enabled
- Description: Converts SPX option-derived walls to SPY-equivalent levels using live SPX/SPY ratio for confluence scoring.
- Data source: Yahoo ^SPX chain + ^SPX/SPY spot ratio
- Last update: per refresh

### SPX Contract Optimizer
- Status: Enabled
- Description: Suggests optimal SPX strike/expiration based on directional bias and proximity to confirmed walls.
- Data source: SPX chain + Trade Planner output
- Last update: per refresh

### Historical Intelligence
- Status: Enabled
- Description: Wall migration analysis, gamma regime detection, and outcome-driven probability calibration.
- Data source: snapshots + setup_outcomes tables
- Last update: continuous

### Auto Snapshot System
- Status: ${spy?.status ?? "unknown"}
- Description: Backend scheduler captures option chain snapshots every 5 minutes from 8:30 AM – 3:00 PM CT on trading days.
- Data source: /api/public/hooks/snapshot-collect (cron-driven)
- Last successful: ${spy?.lastSnapshotAt ?? "n/a"}

### Outcome Tracker
- Status: Enabled
- Description: Records open/high/low/close vs setup grades; computes favorable/adverse excursion and call/put success.
- Data source: setup_outcomes table

### Trade Planner
- Status: Enabled
- Description: Combines walls, SPX confirmation, historical migration, and confidence scoring into actionable plans.

### Probability Engine
- Status: Enabled
- Description: Outcome-calibrated probability per grade/setup using rolling historical hit rates.

### Wall Migration Engine
- Status: Enabled
- Description: Detects intraday and day-over-day movement of Put/Call/Magnet/Gamma walls to grade trend strength.

## Current Calculations

- **Put Wall**: Strike with highest putOI on strikes BELOW spot (within range band).
- **Call Wall**: Strike with highest callOI on strikes ABOVE spot.
- **Magnet**: Strike with highest totalOI (callOI + putOI) across band.
- **Gamma Wall**: Strike with highest combinedGammaScore = Black-Scholes gamma × OI × 100.
- **Support Levels**: Top N put-heavy strikes below spot, ranked by putOI density.
- **Resistance Levels**: Top N call-heavy strikes above spot, ranked by callOI density.
- **Confluence Score**: Weighted sum of wall overlap, SPX confirmation strength, historical hit rate.
- **Setup Grades**:
  - A: confluence ≥ 8 AND SPX strong confirmation AND historical hit > 65%
  - B: confluence ≥ 6 OR SPX moderate confirmation
  - C: confluence ≥ 4
  - D: below thresholds
- **SPX Conversion**: spyEquivalent = spxStrike / (spxSpot / spySpot)
- **Contract Optimizer**: max(probability × payoff) within liquidity filter.
- **Outcome Tracking**: callSuccess = high ≥ callWall; putSuccess = low ≤ putWall; favorable/adverse excursion in %.

## Snapshot System (SPY)
- Collection method: Backend scheduler (cron → POST /api/public/hooks/snapshot-collect)
- Scheduler: every 5 minutes
- Trading hours: 8:30 AM – 3:00 PM CT (78 expected snapshots/day)
- Holiday handling: full-day holidays skipped; early-close days truncated at 12:00 CT
- Last successful run: ${spy?.lastSnapshotAt ?? "n/a"} (${spy?.lastSnapshotMinutesAgo ?? "?"} min ago)
- Today's count: ${spy?.todayCount ?? 0} / expected ${spy?.expectedToday ?? 0}
- Coverage today: ${spy?.todayCoveragePct?.toFixed?.(1) ?? 0}%
- 5-day coverage: ${spy?.last5Days?.coveragePct?.toFixed?.(1) ?? 0}%
- Status: ${spy?.status ?? "unknown"}

### Recent Audit (SPY)
${auditLines || "  - no data"}

## Database Statistics
- Total trading days (with outcomes): ${stats.totalTradingDays}
- Total snapshots: ${stats.totalSnapshots}
- Total outcomes: ${stats.totalOutcomes}
- A setups: ${stats.gradeCounts.A}
- B setups: ${stats.gradeCounts.B}
- C setups: ${stats.gradeCounts.C}
- D setups: ${stats.gradeCounts.D}

## Trade Planner Inputs
- Walls: Put Wall, Call Wall, Magnet, Gamma Wall
- SPX confirmation: Strong (≤0.10%), Moderate (≤0.25%), Weak (≤0.50%)
- Historical: wall migration class, gamma regime, prior outcomes for similar setups
- Confidence: confluence score + SPX boost (capped) + historical hit rate
- Probability: empirical hit rate by grade × current confluence

## SPX Debug Summary
- Current Put Wall (SPX→SPY): ${spx?.putWall ?? "n/a"}
- Current Call Wall (SPX→SPY): ${spx?.callWall ?? "n/a"}
- Current Magnet (SPX→SPY): ${spx?.magnet ?? "n/a"}
- Current Gamma Wall (SPX→SPY): ${spx?.gammaWall ?? "n/a"}
- Note: live top-5 rankings visible in app SPX Debug Panel (requires open chain).

## Known Limitations
- Yahoo Finance quotes can be delayed up to ~15 minutes.
- SPX options do not publish openInterest/volume; rankings use a premium-depth proxy (mid × 1000).
- Gamma is estimated via Black-Scholes with assumed risk-free rate and IV from chain.
- Missing snapshot blocks during outages are not backfilled automatically.
- Outcome stats are sparse on tickers with few completed trading days.
- Experimental: SPX Contract Optimizer scoring weights are still being calibrated.

## Future Roadmap
- Multi-expiration wall confluence (0DTE vs weekly vs monthly)
- Automated snapshot gap backfill via historical chain providers
- VIX/term-structure regime overlay
- Real-time push updates (WebSocket) instead of polling
- ML-based probability calibration replacing rolling hit-rate
- Per-user watchlists and saved trade plans
- Mobile-optimized Strike Map
- Alerting on wall migration / regime shift
`;
}
