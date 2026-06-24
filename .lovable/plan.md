# Version 2 — Institutional Market Structure Dashboard

Transform the app from a wall visualizer into a focused, SPX-first market structure dashboard. The Multi-Expiration Gamma Matrix stays as the primary analytical surface, but every level it surfaces is now derived from a real GEX engine, anchored to SPX, confirmed by SPY/ES/VIX.

## Scope decisions

- **SPX data**: already supported via `^SPX` in `options.functions.ts` (Yahoo returns no OI for SPX — current code synthesizes a depth proxy from mid price). I will keep that proxy but surface it as a **data-quality flag** ("Calculated Gamma / Proxy OI") rather than silently using it.
- **ES futures**: keep `useFuturesQuote("ES=F")` for price/relative position only.
- **VIX**: add `useFuturesQuote("^VIX")` plus a 1-bar direction (rising/falling/neutral) from the existing quote shape.
- **No DB changes.** No new server functions for v1 — everything builds on the existing options fetch and futures hooks.

## New / replaced modules

### `src/lib/gex-engine.ts` (new — single source of truth)
- `calcGamma(S, K, T, iv, r)` Black-Scholes gamma fallback.
- `computeGEX(chain, spot)` → per-strike `{ strike, callOI, putOI, callGamma, putGamma, callGEX, putGEX, netGEX, source: 'real' | 'calculated' | 'missing' }`. Formula exactly as specified: `Call GEX = γ_c × OI_c × 100 × S`, `Put GEX = −γ_p × OI_p × 100 × S`.
- `computeStructure(rows, spot)` → `{ gammaWall, callWall, putWall, gammaFlip, topPosStrike, topNegStrike, totalGEX }`.
- `computeMatrix(byExpiration, spot)` → per-expiration structure + per-strike net GEX grid.
- Pure functions, operate on the **full chain** regardless of UI window.

### `src/lib/confluence-engine.ts` (new)
- Input: SPX levels + SPY levels (converted SPY×10 ≈ SPX for distance check), tolerance 0.15%.
- Output: ranked confluence zones with contributing labels (e.g. `SPX Gamma Wall + SPY Call Wall`).

### `src/lib/expiration-engine.ts` — keep file path, replace body
- Re-export thin wrappers around `gex-engine` so existing imports keep working but produce the new metrics.
- Drop: `dominanceScore`, `dayType`, `confidence` (no longer surfaced).

### `src/lib/gamma-pressure.ts` + `src/components/GammaPressureMap.tsx` — replace
- Rebuild from `computeGEX` rows. Bidirectional horizontal bars per strike: positive GEX = green support, negative GEX = red resistance. Mark `gammaFlip`, `topPos`, `topNeg`, and confluence strikes.
- Hover card: strike, call OI, put OI, call γ, put γ, net GEX, top contributing expiration.

### `src/components/GammaMatrix.tsx` — extend
- Reuse current grid layout. Cells now show **Net GEX** values formatted as `1.2K / 125K / 14.2M / 1.1B` (new `formatGEX` helper). Color buckets per spec: dark-green / green / gray / red / dark-red. Bottom row: Total GEX, Strongest Strike, Largest +GEX, Largest −GEX per expiration. Expiration tabs: 0DTE / Next / Weekly / Monthly / All.

### New panel components
- `src/components/KeyLevelsPanel.tsx` — top-of-dashboard strip: SPX Gamma/Call/Put/Flip, SPY Gamma/Call/Put/Flip, Highest Confluence, Spot. Compact 2-row layout.
- `src/components/ConfluenceZones.tsx` — list/grid of confluence levels with badges.
- `src/components/SPXStructurePanel.tsx` — SPX wall, call wall, put wall, gamma flip, highest +GEX, highest −GEX.
- `src/components/SPYConfirmationPanel.tsx` — same metrics for SPY.
- `src/components/ESVIXPanel.tsx` — ES price + relative position (above/below SPX gamma wall converted, inside confluence); VIX value + direction badge.
- `src/components/DataQualityBadge.tsx` — small chip: `Real Gamma` (green), `Calculated Gamma` (amber), `Missing Data` (red), driven by per-symbol source counts.

## `src/routes/index.tsx` refactor

The current 8031-line file is the bottleneck. I will:
1. Keep snapshot/auth/data-fetch logic intact.
2. Add a second options fetch for `^SPX` (parallel to existing SPY/XSP fetch). Both feed the new engine.
3. Replace the dashboard JSX with the new ordered layout:
   ```text
   1. KeyLevelsPanel
   2. ConfluenceZones
   3. GammaPressureMap (v2)
   4. GammaMatrix (primary)
   5. SPXStructurePanel
   6. SPYConfirmationPanel
   7. ESVIXPanel
   ```
4. **Remove from the rendered tree** (files stay on disk, untouched, but no longer imported here): `MarketStructureCard`, `AlertsPanel`, `ExpirationComparison`, `WallIntelligencePanel`, `StrikeMap` extras, `ProfitMaximizerPanel`, `SimpleExtras`, Day Type / Gravity / Trade Zone / Setup Grades / Confidence / Respect / Historical Win Rate / AI Recommendation blocks.
5. The Strike Map itself: keep accessible but moved below the new panels (or behind a toggle) so the matrix is primary. Visible-window control (Compact 20 / Standard 35 / Wide 50 / Full) lives on the matrix and applies only to display — calculations always use full chain.
6. `window.__marketStructure` / `window.__gammaPressureMap` continue to publish so `ai-review.tsx` keeps working.

## Data quality handling

- Per symbol, classify each strike row's gamma source.
- If `>80%` real → `Real Gamma`. If majority Black-Scholes → `Calculated Gamma`. If chain missing critical fields → `Missing Data` and panel renders a clear empty state instead of fabricated numbers.

## Out of scope (this pass)

- Persisting v2 metrics to Supabase (matrix already publishes to window for AI Review).
- Reworking AI Review / Day Validation copy (separate task).
- Touching Trade Planner internals.
- Custom expiration date picker beyond the 0DTE / Next / Weekly / Monthly / All set.

## Risk / cleanup

- The index.tsx refactor is the largest piece. I will edit in place rather than rewrite the file, keeping data-fetch hooks, snapshot writes, and `window.*` publishers intact. Removed sections become deletions only — no behavioural change to the underlying data pipeline.
- If the SPX chain fetch fails, panels degrade gracefully with `Missing Data` badges; SPY remains usable on its own.
