# Institutional Strike Map v3.6 — Build Plan

The current `StrikeChart` is an SPY-OI bar chart with a few `Tag` chips. To become the app's main visual market-structure engine, it needs a new weighted scoring model, cluster/label rendering, directional-pull arrows, a quick-read header, and AI-Review diagnostics — all reading from the *same* level objects already used by TCC and Market Map.

## 1. New module — `src/lib/strike-map.ts`

Single calculation; consumed by StrikeMap, MarketMap, AI Review.

```text
buildInstitutionalStrikeMap({
  price, levels, spxConfirm, futures, wallAgreement,
  history, ratio, spxPrice, spyPrice
}) → {
  bins: StrikeBin[],      // per-strike scores + contributors
  clusters: Cluster[],    // grouped within band tolerance
  topSupport: Cluster[3], // for quick-read header & highlights
  topResistance: Cluster[3],
  primarySupport, primaryResistance,
  magnet, gammaWall,      // mirrored from levels for consistency
  pullTarget, pullDirection, pullStrength,
  diagnostics: { topTen, missingLabels[] }
}
```

Per bin:

| Field | Source | Default weight |
|---|---|---|
| spyWeight | SPY put/call OI + gamma rows | 0.25 |
| spxWeight | SPX confirmation marks (converted to SPY scale via ratio) | 0.20 |
| gammaWeight | `levels.gammaWall` membership | 0.15 |
| magnetWeight | `levels.activeMagnet` / magnet | 0.10 |
| futuresWeight | ES futures key level (from `confirmation-engine`) | 0.05 |
| wallAgreementWeight | matching cluster in `WallAgreementResult` | 0.15 |
| historicalHitWeight | gamma/magnet hit rates from history | 0.10 |

Role assignment per bin: `support` if strike < price, `resistance` if > price, `magnet` if within 0.15% — same rule already used in `wall-agreement.ts` for parity.

Total support / resistance scores normalised to 0–10. Pull score derives directly from `computeDirectionalPull` already built in v4 (re-exported, not recomputed).

Cluster grouping reuses `bandTolerancePct` from `wall-agreement.ts` so SPY 750 + SPX 7500-equivalent fall into one badge.

## 2. Refactor — `src/components/StrikeMap.tsx` (extracted from `routes/index.tsx`)

Replaces the inline `StrikeChart`. Reads the strike-map object only.

Layout:

```text
┌─ Quick-Read Header ───────────────────────────────────────────┐
│ Price 746.74 | Support 746.68 | Pull → 750 | Resistance 750  │
│ Likely path: 746.68 → 750.00                                  │
│ Setup lean: Call scalp toward magnet unless 746.68 breaks     │
├─ Cluster Badges row ─────────────────────────────────────────┤
│ 🔥 Resistance 750 10/10  🧲 Magnet 750 8.9/10  🟢 Sup 746.68 │
├─ Bars ──────────────────────────────────────────────────────┤
│ green-left = support score, red-right = resistance score    │
│ price highlighted with full-width blue rule                  │
│ pull arrow ⬆/⬇ floats next to current-price row              │
│ label column stacks all matching labels; never suppressed    │
└─ Legend ────────────────────────────────────────────────────┘
```

Tooltip (native `title=` for now to keep it light) lists every contributor + weight breakdown.

Weak strikes (combined score <2/10) dim to 30% opacity. Top-3 support/resistance get glow ring.

## 3. Label rendering

Every label always rendered, never suppressed:
SPY Put/Call/Gamma/Magnet, SPX Put/Call/Gamma/Magnet (converted), ES futures, Price.

If two labels share a row → stacked vertically inside the same label column. If 3+, collapse to cluster badge `Cluster ×N` that expands the contributor list on hover.

## 4. Consistency layer

`StrikeMap`, `MarketMap`, and `TradeCommandCenter` already pass the same `levels` object. The new module reads from that same `levels`, plus `spxConfirm`, `futuresConf`, `wallAgreement`, `history` — all already in scope where StrikeChart is rendered today.

Publishes `window.__strikeMap = { primarySupport, primaryResistance, magnet, gammaWall, top10, missingLabels, generatedAtUtc }` for the AI-Review consistency check.

## 5. AI Review additions (`src/routes/ai-review.tsx`)

New section `## v3.6.0 — Institutional Strike Map Diagnostics`:

- Top-10 strike table with all per-source weights + total score + cluster type + contributors
- Missing-Label Audit (expected labels list, rendered yes/no)
- Strike Map vs Market Map vs TCC consistency check (uses existing `__marketMap` + `__marketWallsTCC`)

## 6. Files touched

- **New**: `src/lib/strike-map.ts`, `src/components/StrikeMap.tsx`
- **Edited**: `src/routes/index.tsx` (replace `StrikeChart` call sites with `<StrikeMap />`, delete old `StrikeChart` function), `src/routes/ai-review.tsx` (new diagnostics block), `src/lib/known-features.ts` (register v3.6.0)

## 7. Out of scope (call out so we don't surprise you later)

- No new data sources — uses what `useFuturesQuote`, `spxConfirm`, `wallAgreement`, `history`, `levels` already provide. If ES futures level isn't already in `confirmation-engine` output, we fall back to "Futures Weight = 0" and label it `—` rather than fabricate.
- Tooltips stay native `title=` rather than a custom popover, to keep bundle small. Easy to upgrade later if you want a richer hover.
- We won't change `Levels` typing or the magnet-integrity pipeline; the map only *reads* what TCC has already validated.

Approve and I'll build it in one pass, ending with a screenshot of `/` so you can verify the new map.
