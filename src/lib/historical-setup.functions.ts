import { createServerFn } from "@tanstack/react-start";

/**
 * Historical Setup Analytics — match the current setup fingerprint against
 * previously recorded outcomes using a multi-level cascade and return
 * aggregate behaviour.
 *
 * Cascade (Historical Match Engine v2):
 *   L1 Exact            — same full fingerprint
 *   L2 Grade+Bias+Regime — first 3 segments equal
 *   L3 Bias+Regime       — segments 2 & 3 equal
 *   L4 Bias only         — segment 2 equal
 *   L5 Regime only       — segment 3 equal
 *   L6 Any setup         — all rows for ticker (fallback floor)
 *
 * The engine always evaluates every level and returns per-level counts so the
 * UI / AI Review can audit *why* a particular sample was used.
 */

export type SampleQuality = "Insufficient" | "Low" | "Moderate" | "High";
export type MatchTier =
  | "Exact"
  | "Near"        // Grade+Bias+Regime
  | "Broad"       // Bias+Regime
  | "Bias"
  | "Regime"
  | "Any"
  | "None";

export type HistoricalSetupMatches = {
  fingerprint: string;            // original fingerprint requested
  usedFingerprint: string;        // descriptor of the tier actually used
  ticker: string;
  matches: number;
  wins: number;
  losses: number;
  winRate: number | null;
  lossRate: number | null;
  avgMovePct: number | null;
  avgFavorablePct: number | null;
  avgAdversePct: number | null;
  bestPct: number | null;
  worstPct: number | null;
  targets: {
    gammaWall: { hitRate: number | null; avgMinutes: number | null };
    magnet: { hitRate: number | null; avgMinutes: number | null };
    callWall: { hitRate: number | null; avgMinutes: number | null };
    putWall: { hitRate: number | null; avgMinutes: number | null };
  };
  avgMinutesToFirstTarget: number | null;
  quality: SampleQuality;
  verdict: "Favorable" | "Unfavorable" | "Mixed" | "Unknown";
  confidenceAdjustment: number; // -15..+15

  /** Tier actually used for the returned aggregates. */
  matchTier: MatchTier;
  /** Counts found at every tier (always populated, even if not chosen). */
  tierCounts: {
    exact: number;
    near: number;          // Grade+Bias+Regime
    broad: number;         // Bias+Regime
    bias: number;
    regime: number;
    any: number;
  };
  /** Human-readable reason explaining tier selection. */
  tierReason: string;
};

const EMPTY = (fingerprint: string, ticker: string): HistoricalSetupMatches => ({
  fingerprint,
  usedFingerprint: fingerprint,
  ticker,
  matches: 0,
  wins: 0,
  losses: 0,
  winRate: null,
  lossRate: null,
  avgMovePct: null,
  avgFavorablePct: null,
  avgAdversePct: null,
  bestPct: null,
  worstPct: null,
  targets: {
    gammaWall: { hitRate: null, avgMinutes: null },
    magnet: { hitRate: null, avgMinutes: null },
    callWall: { hitRate: null, avgMinutes: null },
    putWall: { hitRate: null, avgMinutes: null },
  },
  avgMinutesToFirstTarget: null,
  quality: "Insufficient",
  verdict: "Unknown",
  confidenceAdjustment: 0,
  matchTier: "None",
  tierCounts: { exact: 0, near: 0, broad: 0, bias: 0, regime: 0, any: 0 },
  tierReason: "No outcomes in database for this ticker yet.",
});

function classifyQuality(n: number): SampleQuality {
  if (n >= 100) return "High";
  if (n >= 20) return "Moderate";
  if (n >= 5) return "Low";
  return "Insufficient";
}

function avg(values: Array<number | null | undefined>): number | null {
  const xs = values.filter((v): v is number => typeof v === "number" && isFinite(v));
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function rate(hits: number, n: number): number | null {
  if (n <= 0) return null;
  return Math.round((hits / n) * 100);
}

const COLS =
  "setup_fingerprint, bias, call_success, put_success, move_pct, favorable_excursion_pct, adverse_excursion_pct, target_hit_gamma_wall, target_hit_magnet, target_hit_call_wall, target_hit_put_wall, minutes_to_gamma_wall, minutes_to_magnet, minutes_to_call_wall, minutes_to_put_wall";

/** Minimum rows considered statistically usable at any non-Exact tier. */
const MIN_USABLE = 5;
/** Hard floor: when ANY data exists for the ticker, always return at least
 *  this many "nearest setups" (Match Engine v3 — never report 0). */
const MIN_FLOOR = 10;

export const fetchHistoricalMatches = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      fingerprint: string;
      ticker: string;
      /** Deprecated — kept for backwards-compat; cascade always runs. */
      fallbackMinMatches?: number;
    }) => ({
      fingerprint: d.fingerprint.trim(),
      ticker: d.ticker.toUpperCase(),
    }),
  )
  .handler(async ({ data }): Promise<HistoricalSetupMatches> => {
    if (!data.fingerprint) return EMPTY("", data.ticker);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: allRows } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .select(COLS)
      .eq("ticker", data.ticker)
      .limit(5000);

    const rows = (allRows ?? []) as any[];
    if (!rows.length) return EMPTY(data.fingerprint, data.ticker);

    const parts = data.fingerprint.split("_");
    const [grade, bias, regime /*, position, spx*/] = parts;
    const ciEq = (a: string | undefined, b: string | undefined) =>
      !!a && !!b && a.toLowerCase() === b.toLowerCase();

    // ── Bucket per tier (case-insensitive segment compare) ────────────────
    const exact: any[] = [];
    const near: any[] = [];      // grade+bias+regime
    const broad: any[] = [];     // bias+regime
    const biasOnly: any[] = [];
    const regimeOnly: any[] = [];

    for (const r of rows) {
      const fp = String(r.setup_fingerprint ?? "");
      if (!fp) continue;
      const fpParts = fp.split("_");
      const [g, b, rg] = fpParts;

      if (fp.toLowerCase() === data.fingerprint.toLowerCase()) exact.push(r);
      if (ciEq(g, grade) && ciEq(b, bias) && ciEq(rg, regime)) near.push(r);
      if (ciEq(b, bias) && ciEq(rg, regime)) broad.push(r);
      if (ciEq(b, bias)) biasOnly.push(r);
      if (ciEq(rg, regime)) regimeOnly.push(r);
    }

    const tierCounts = {
      exact: exact.length,
      near: near.length,
      broad: broad.length,
      bias: biasOnly.length,
      regime: regimeOnly.length,
      any: rows.length,
    };

    type Pick = { rows: any[]; tier: MatchTier; label: string; reason: string };
    const candidates: Pick[] = [
      { rows: exact,      tier: "Exact",  label: data.fingerprint,                    reason: "Exact fingerprint match." },
      { rows: near,       tier: "Near",   label: `${grade}_${bias}_${regime}_*`,      reason: `Same Grade + Bias + Regime (${grade}/${bias}/${regime}).` },
      { rows: broad,      tier: "Broad",  label: `*_${bias}_${regime}_*`,             reason: `Same Bias + Regime (${bias}/${regime}) — fingerprint widened to recover sample.` },
      { rows: biasOnly,   tier: "Bias",   label: `*_${bias}_*`,                       reason: `Same Bias (${bias}) — regime "${regime}" rare historically.` },
      { rows: regimeOnly, tier: "Regime", label: `*_*_${regime}_*`,                   reason: `Same Regime (${regime}) — bias-aligned sample too small.` },
      { rows: rows,       tier: "Any",    label: `${data.ticker} — all setups`,        reason: "Nearest setups fallback — widened to all historical outcomes for this ticker (Match Engine v3 floor)." },
    ];

    let chosen: Pick | null = null;
    for (const c of candidates) {
      if (c.rows.length >= MIN_USABLE) { chosen = c; break; }
    }
    if (!chosen) {
      chosen = [...candidates].filter((c) => c.rows.length > 0).sort((a, b) => b.rows.length - a.rows.length)[0] ?? null;
    }
    if (!chosen) return EMPTY(data.fingerprint, data.ticker);

    // ── Nearest-Setups floor: pad to MIN_FLOOR using ticker-wide rows ─────
    // ranked by fingerprint segment overlap with the requested fingerprint.
    if (chosen.rows.length < MIN_FLOOR && rows.length >= MIN_FLOOR) {
      const reqParts = data.fingerprint.toLowerCase().split("_");
      const seen = new Set(chosen.rows);
      const scoreFp = (fp: string): number => {
        const p = fp.toLowerCase().split("_");
        let s = 0;
        for (let i = 0; i < Math.min(p.length, reqParts.length); i++) {
          if (p[i] === reqParts[i]) s += 5 - i; // earlier segments worth more
        }
        return s;
      };
      const ranked = [...rows]
        .filter((r) => !seen.has(r))
        .map((r) => ({ r, score: scoreFp(String(r.setup_fingerprint ?? "")) }))
        .sort((a, b) => b.score - a.score);
      const need = MIN_FLOOR - chosen.rows.length;
      const padded = [...chosen.rows, ...ranked.slice(0, need).map((x) => x.r)];
      chosen = {
        ...chosen,
        rows: padded,
        tier: chosen.tier === "Any" ? "Any" : chosen.tier,
        label: `${chosen.label} + nearest`,
        reason: `${chosen.reason} Padded with ${need} nearest setup${need === 1 ? "" : "s"} (by segment overlap) to satisfy Match Engine v3 minimum floor of ${MIN_FLOOR}.`,
      };
    }


    const usedRows = chosen.rows;

    // ── Aggregate over chosen sample ──────────────────────────────────────
    const useCall = bias === "Bullish";
    const usePut = bias === "Bearish";

    let wins = 0, losses = 0, counted = 0;
    for (const r of usedRows) {
      let success: boolean | null = null;
      if (useCall) success = r.call_success;
      else if (usePut) success = r.put_success;
      else {
        success =
          r.call_success === true || r.put_success === true
            ? true
            : r.call_success === false && r.put_success === false
              ? false
              : null;
      }
      if (success === null) continue;
      counted += 1;
      if (success) wins += 1; else losses += 1;
    }

    const moves = usedRows.map((r) => Number(r.move_pct)).filter((v) => isFinite(v));
    const favs = usedRows.map((r) => Number(r.favorable_excursion_pct)).filter((v) => isFinite(v));
    const advs = usedRows.map((r) => Number(r.adverse_excursion_pct)).filter((v) => isFinite(v));
    const bestPct = moves.length ? Math.max(...moves) : null;
    const worstPct = moves.length ? Math.min(...moves) : null;

    function targetStats(hitKey: string, minKey: string) {
      const hits = usedRows.filter((r) => r[hitKey] === true).length;
      const total = usedRows.filter((r) => r[hitKey] === true || r[hitKey] === false).length;
      const minutes = avg(usedRows.filter((r) => r[hitKey] === true).map((r) => Number(r[minKey])));
      return {
        hitRate: rate(hits, total),
        avgMinutes: minutes != null ? Math.round(minutes) : null,
      };
    }

    const targets = {
      gammaWall: targetStats("target_hit_gamma_wall", "minutes_to_gamma_wall"),
      magnet: targetStats("target_hit_magnet", "minutes_to_magnet"),
      callWall: targetStats("target_hit_call_wall", "minutes_to_call_wall"),
      putWall: targetStats("target_hit_put_wall", "minutes_to_put_wall"),
    };

    const firstTargetMinutes = usedRows
      .map((r) => {
        const xs = [r.minutes_to_gamma_wall, r.minutes_to_magnet, r.minutes_to_call_wall, r.minutes_to_put_wall]
          .map(Number).filter((v) => isFinite(v) && v >= 0);
        return xs.length ? Math.min(...xs) : null;
      })
      .filter((v): v is number => v != null);
    const avgMinutesToFirstTarget = firstTargetMinutes.length
      ? Math.round(firstTargetMinutes.reduce((a, b) => a + b, 0) / firstTargetMinutes.length)
      : null;

    const winRate = rate(wins, counted);
    const lossRate = rate(losses, counted);
    const matches = usedRows.length;
    const quality = classifyQuality(counted || matches);

    let verdict: HistoricalSetupMatches["verdict"] = "Unknown";
    if (quality !== "Insufficient" && winRate != null) {
      if (winRate >= 60) verdict = "Favorable";
      else if (winRate <= 40) verdict = "Unfavorable";
      else verdict = "Mixed";
    }

    // Confidence adjustment — applied with at least Low sample, dampened by tier.
    // Narrower tier → more trust. Broader tier → diluted credit.
    let confidenceAdjustment = 0;
    if (quality !== "Insufficient" && winRate != null) {
      const base = winRate;
      const delta = Math.max(-15, Math.min(15, Math.round((base - 50) * 0.6)));
      const tierWeight =
        chosen.tier === "Exact" ? 1 :
        chosen.tier === "Near"  ? 0.85 :
        chosen.tier === "Broad" ? 0.7 :
        chosen.tier === "Bias"  ? 0.5 :
        chosen.tier === "Regime"? 0.4 : 0.25;
      const qualityWeight = quality === "High" ? 1 : quality === "Moderate" ? 0.75 : 0.5;
      confidenceAdjustment = Math.round(delta * tierWeight * qualityWeight);
    }

    return {
      fingerprint: data.fingerprint,
      usedFingerprint: chosen.label,
      ticker: data.ticker,
      matches,
      wins,
      losses,
      winRate,
      lossRate,
      avgMovePct: avg(moves),
      avgFavorablePct: avg(favs),
      avgAdversePct: avg(advs),
      bestPct,
      worstPct,
      targets,
      avgMinutesToFirstTarget,
      quality,
      verdict,
      confidenceAdjustment,
      matchTier: chosen.tier,
      tierCounts,
      tierReason: chosen.reason,
    };
  });

// ────────────────────────────────────────────────────────────────────────────
// Regime Statistics — aggregate outcomes by regime (segment 3 of fingerprint).
// Used by the AI Review Package and Historical Match Engine status section.
// ────────────────────────────────────────────────────────────────────────────

export type RegimeStat = {
  regime: string;
  matches: number;
  winRate: number | null;
  avgMovePct: number | null;
  targetHitRate: number | null; // any target hit
};

export type HistoricalEngineStatus = {
  ticker: string;
  totalOutcomes: number;
  uniqueFingerprints: number;
  topFingerprints: { fingerprint: string; count: number; winRate: number | null }[];
  topRegimes: RegimeStat[];
  regimeStats: RegimeStat[];
};

export const fetchHistoricalEngineStatus = createServerFn({ method: "POST" })
  .inputValidator((d: { ticker?: string }) => ({ ticker: (d.ticker ?? "SPY").toUpperCase() }))
  .handler(async ({ data }): Promise<HistoricalEngineStatus> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .select(
        "setup_fingerprint, call_success, put_success, move_pct, target_hit_gamma_wall, target_hit_magnet, target_hit_call_wall, target_hit_put_wall",
      )
      .eq("ticker", data.ticker)
      .limit(5000);

    const list = (rows ?? []) as any[];
    if (!list.length) {
      return { ticker: data.ticker, totalOutcomes: 0, uniqueFingerprints: 0, topFingerprints: [], topRegimes: [], regimeStats: [] };
    }

    // Group by fingerprint
    const fpGroups = new Map<string, any[]>();
    const regimeGroups = new Map<string, any[]>();
    for (const r of list) {
      const fp = String(r.setup_fingerprint ?? "");
      if (!fp) continue;
      (fpGroups.get(fp) ?? fpGroups.set(fp, []).get(fp)!).push(r);
      const parts = fp.split("_");
      const regime = parts[2] ?? "Unknown";
      (regimeGroups.get(regime) ?? regimeGroups.set(regime, []).get(regime)!).push(r);
    }

    function statsFor(group: any[]) {
      let wins = 0, counted = 0;
      let hits = 0, hitTotal = 0;
      const moves: number[] = [];
      for (const r of group) {
        // either-side success
        const s = r.call_success === true || r.put_success === true
          ? true
          : r.call_success === false && r.put_success === false ? false : null;
        if (s !== null) { counted += 1; if (s) wins += 1; }
        const m = Number(r.move_pct);
        if (isFinite(m)) moves.push(m);
        for (const k of ["target_hit_gamma_wall","target_hit_magnet","target_hit_call_wall","target_hit_put_wall"]) {
          if (r[k] === true || r[k] === false) { hitTotal += 1; if (r[k] === true) hits += 1; }
        }
      }
      return {
        winRate: counted ? Math.round((wins / counted) * 100) : null,
        avgMovePct: moves.length ? +(moves.reduce((a, b) => a + b, 0) / moves.length).toFixed(2) : null,
        targetHitRate: hitTotal ? Math.round((hits / hitTotal) * 100) : null,
      };
    }

    const topFingerprints = [...fpGroups.entries()]
      .map(([fingerprint, group]) => ({ fingerprint, count: group.length, ...statsFor(group) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map((x) => ({ fingerprint: x.fingerprint, count: x.count, winRate: x.winRate }));

    const regimeStats: RegimeStat[] = [...regimeGroups.entries()]
      .map(([regime, group]) => ({ regime, matches: group.length, ...statsFor(group) }))
      .sort((a, b) => b.matches - a.matches);

    const topRegimes = [...regimeStats]
      .filter((r) => r.winRate != null)
      .sort((a, b) => (b.winRate ?? 0) - (a.winRate ?? 0))
      .slice(0, 5);

    return {
      ticker: data.ticker,
      totalOutcomes: list.length,
      uniqueFingerprints: fpGroups.size,
      topFingerprints,
      topRegimes,
      regimeStats,
    };
  });
