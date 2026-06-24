
# ITMatrix-Level Market Walls Upgrade

This is a large, multi-system upgrade. Below is the staged plan. I'll implement in 3 phases so we can verify build stability between major surface changes. Existing Strike Map, Magnet, Walls, Expected Range, Historical Intelligence, Trade Planner all preserved — additive only.

## Phase 1 — Calculation Core & Expiration Engine

**Files:** `src/lib/options.functions.ts`, new `src/lib/expiration-engine.ts`, new `src/lib/wall-intelligence.ts`

- Extend the options fetcher to optionally return **multiple expirations** (today/next/weekly/monthly + raw list) instead of only one. Existing single-expiry callers keep working.
- New `expiration-engine.ts`: given a chain + selected expiry (or "combined"), compute per-expiry: Put Wall, Call Wall, Magnet, Gamma Wall, Gamma Flip Zone, Expected Move, **Gamma Dominance Score (0-100)**.
- Gamma Dominance heuristic: ratio of gamma-concentration mass (top 3 gamma strikes / total gamma OI) vs. magnet-OI mass, scaled 0-100. <30 Magnet / 30-60 Mixed / 60-100 Gamma.
- **Critical rule enforced here**: all calculations consume the *full* chain for that expiry. Visible-window state lives only in the UI layer.
- `wall-intelligence.ts`: per-wall Strength (0-10), Stability, Distance %, Respect Rate (from `day_validations` history), and Migration vs. last snapshot.

## Phase 2 — Gamma Pressure Map v2 + Market Structure Card

**Files:** `src/lib/gamma-pressure.ts` (extend), `src/components/GammaPressureMap.tsx` (extend), new `src/components/MarketStructureCard.tsx`

- Upgrade Pressure Map: horizontal heat ladder (green positive / red negative / neutral), labeled **Strongest +Gamma**, **Strongest −Gamma**, **Gamma Flip Zone**.
- New `MarketStructureCard`: Dominance Score gauge + interpretation text, Strongest +/− Gamma, Flip Zone, current Magnet/Put/Call/Gamma Wall — all read from the new expiration engine.
- New `DayTypeEngine` (inside `expiration-engine.ts`): classifies Magnet / Gamma / Trend / Range / Balanced / Wall Expansion / Wall Compression with confidence %, shown in the structure card.

## Phase 3 — UI Shell, Strike Range, Comparison Table, Alerts

**Files:** `src/routes/index.tsx`, `src/components/StrikeMap.tsx`, new `src/components/ExpirationSelector.tsx`, new `src/components/ExpirationComparison.tsx`, new `src/components/WallIntelligencePanel.tsx`, new `src/components/AlertsPanel.tsx`

- **Expiration Selector** (Today / Next / Weekly / Monthly / Custom / Combined) at top — state hoisted in `index.tsx`, drives all downstream panels.
- **Strike Map display modes**: Compact 20 / Standard 35 (default) / Wide 50 / Full Chain. Calculations untouched; only `visibleStrikes` slice changes. When a major level (Wall/Magnet) is outside the window: render "Major level outside current view: 725 Put Wall" banner.
- **Expiration Comparison Table**: rows per expiry with DTE, Put/Call/Gamma Wall, Magnet, Dominance, Expected Move; sortable by DTE / Dominance / Expected Move.
- **Key Level Prioritization**: rank Gamma > Call > Put > Magnet, detect overlap → "High Confluence Zone" badge.
- **Wall Intelligence Panel**: per-wall strength/respect/distance + migration history (last N snapshots from `day_validations`).
- **Alerts Panel**: client-side rules: price ≤0.1% from Gamma Wall / Magnet / migration jumps / Dominance >60 / Confluence reached. Toast + persistent list (in-memory; persistence optional later).
- Final dashboard order: Market Structure → Gamma Pressure Map → Expiration Selector → Comparison Table → Key Levels → Strike Map → Historical Intelligence → Trade Planner.

## Technical Notes

- No DB schema changes required for v1; alerts and migration history pull from existing `snapshots` / `day_validations`.
- All new modules are pure TS; no server fns added. `options.functions.ts` extension stays backward compatible (new optional `expirations?: string[]` arg, defaults to current behavior).
- `window.__marketStructure` / `__gammaPressureMap` / `__marketWallsTCC` continue to publish so AI Review consistency audit keeps passing — extended with `selectedExpiration`, `dominanceScore`, `dayType`.
- Strike Map calculation isolation guaranteed by computing in `expiration-engine.ts` *before* the visible slice is taken.

## Scope I am NOT doing this pass (call out for follow-up)

- Persisting alert history to Supabase (kept in-memory for now).
- Server-side cron-driven expiration backfills.
- Custom expiration date picker UI beyond a simple dropdown of available expiries.

If you approve, I'll implement Phase 1 → 2 → 3 in sequence and verify each phase builds before moving on.
