import type { ChangeCategory } from "@/lib/ai-review.functions";

/**
 * Authoritative feature inventory shared by:
 *   - AI Review Package (change-log backfill, consistency check, report)
 *   - Dashboard auto-maintenance (silent backfill + roadmap sync on load)
 *   - System Health Card (change log / roadmap pillars)
 *
 * `entry_at` is the precise ship timestamp (Central Time). It is persisted
 * as `created_at` on backfill so the chronological timeline reflects ship
 * order even when multiple features land on the same calendar day.
 */
export type KnownFeature = {
  feature: string;
  description: string;
  category: ChangeCategory;
  version: string;
  entry_date: string;
  entry_at: string;
};

export const APP_VERSION = "2.4.0";
export const APP_BUILD_DATE = "2026-06-21";

export const KNOWN_FEATURES: KnownFeature[] = [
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
  { feature: "Autonomous Data Integrity & Self-Healing System v1", description: "Removes the need for manual Rescan / Generate Missing Change Logs / roadmap audit. On dashboard load and AI Review generation, the app silently backfills missing change-log entries, syncs the roadmap, computes a 5-pillar System Health score (snapshot coverage, historical outcomes, futures freshness, change log sync, roadmap sync), tracks snapshot recovery rate, and exposes Project Maturity (Architecture/Data/Validation/Calibration).", category: "New Feature", version: "2.3.0", entry_date: "2026-06-21", entry_at: "2026-06-21T21:00:00Z" },
  { feature: "Auto Change Log Maintenance", description: "Dashboard and AI Review now run backfillChangeLog + syncRoadmap automatically on mount; no manual button presses required.", category: "Infrastructure", version: "2.3.0", entry_date: "2026-06-21", entry_at: "2026-06-21T21:02:00Z" },
  { feature: "Snapshot Self-Healing", description: "When today's coverage drops below 80%, the dashboard silently calls attemptSnapshotRecovery to capture a fresh snapshot during the trading window. Recovery rate is surfaced in System Health.", category: "Infrastructure", version: "2.3.0", entry_date: "2026-06-21", entry_at: "2026-06-21T21:04:00Z" },
  { feature: "System Health Score", description: "0-100 overall health rollup with five pillars (Snapshot Coverage, Historical Outcomes, Futures Freshness, Change Log Sync, Roadmap Sync), each tiered Excellent/Healthy/Warning/Critical.", category: "New Feature", version: "2.3.0", entry_date: "2026-06-21", entry_at: "2026-06-21T21:06:00Z" },
  { feature: "Project Maturity Score", description: "Architecture / Data Collection / Historical Validation / Confidence Calibration percentages with a 'next priority' hint so future work focuses on the weakest pillar (typically data, not features).", category: "New Feature", version: "2.3.0", entry_date: "2026-06-21", entry_at: "2026-06-21T21:08:00Z" },
];
