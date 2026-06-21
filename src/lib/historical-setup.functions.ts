import { createServerFn } from "@tanstack/react-start";

/**
 * Historical Setup Analytics — match the current setup fingerprint against
 * previously recorded outcomes and return aggregate behaviour.
 *
 * A "fingerprint" is the deterministic label produced by
 * `buildSetupFingerprint` on the client (see src/lib/setup-fingerprint.ts).
 *
 * The returned shape is rendered by the Trade Command Center and the
 * AI Review Package.
 */

export type SampleQuality = "Insufficient" | "Low" | "Moderate" | "High";

export type HistoricalSetupMatches = {
  fingerprint: string;
  ticker: string;
  matches: number;
  wins: number;
  losses: number;
  winRate: number | null;          // 0..100
  lossRate: number | null;         // 0..100
  avgMovePct: number | null;
  avgFavorablePct: number | null;
  avgAdversePct: number | null;
  bestPct: number | null;
  worstPct: number | null;
  // Target analytics (null if no rows have the field populated)
  targets: {
    gammaWall: { hitRate: number | null; avgMinutes: number | null };
    magnet: { hitRate: number | null; avgMinutes: number | null };
    callWall: { hitRate: number | null; avgMinutes: number | null };
    putWall: { hitRate: number | null; avgMinutes: number | null };
  };
  avgMinutesToFirstTarget: number | null;
  quality: SampleQuality;
  verdict: "Favorable" | "Unfavorable" | "Mixed" | "Unknown";
  confidenceAdjustment: number; // -15..+15 applied on top of base confidence
};

const EMPTY = (fingerprint: string, ticker: string): HistoricalSetupMatches => ({
  fingerprint,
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

export const fetchHistoricalMatches = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      fingerprint: string;
      ticker: string;
      /** When fingerprint has fewer than this many matches, fall back to a
       *  coarser prefix match (Grade_Bias_Regime) so we still return *something*
       *  useful in early data conditions. */
      fallbackMinMatches?: number;
    }) => ({
      fingerprint: d.fingerprint.trim(),
      ticker: d.ticker.toUpperCase(),
      fallbackMinMatches: d.fallbackMinMatches ?? 5,
    }),
  )
  .handler(async ({ data }): Promise<HistoricalSetupMatches> => {
    if (!data.fingerprint) return EMPTY("", data.ticker);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    async function queryByFingerprint(fp: string) {
      const { data: rows } = await supabaseAdmin
        .from("setup_outcomes" as any)
        .select(
          "setup_fingerprint, bias, call_success, put_success, move_pct, favorable_excursion_pct, adverse_excursion_pct, target_hit_gamma_wall, target_hit_magnet, target_hit_call_wall, target_hit_put_wall, minutes_to_gamma_wall, minutes_to_magnet, minutes_to_call_wall, minutes_to_put_wall",
        )
        .eq("ticker", data.ticker)
        .eq("setup_fingerprint", fp)
        .limit(1000);
      return (rows ?? []) as any[];
    }

    let rows = await queryByFingerprint(data.fingerprint);
    let usedFingerprint = data.fingerprint;
    let isFallback = false;

    const COLS =
      "setup_fingerprint, bias, call_success, put_success, move_pct, favorable_excursion_pct, adverse_excursion_pct, target_hit_gamma_wall, target_hit_magnet, target_hit_call_wall, target_hit_put_wall, minutes_to_gamma_wall, minutes_to_magnet, minutes_to_call_wall, minutes_to_put_wall";
    const parts = data.fingerprint.split("_");

    // Near match: Grade_Bias_Regime prefix (any position / spx).
    if (rows.length < data.fallbackMinMatches && parts.length >= 3) {
      const coarse = parts.slice(0, 3).join("_");
      if (coarse && coarse !== data.fingerprint) {
        const { data: prefixRows } = await supabaseAdmin
          .from("setup_outcomes" as any)
          .select(COLS)
          .eq("ticker", data.ticker)
          .like("setup_fingerprint", `${coarse}_%`)
          .limit(1000);
        const fallback = (prefixRows ?? []) as any[];
        if (fallback.length > rows.length) {
          rows = fallback;
          usedFingerprint = `${coarse}_* (near)`;
          isFallback = true;
        }
      }
    }

    // Broad match: Bias + Regime only — much larger sample.
    if (rows.length < data.fallbackMinMatches && parts.length >= 3) {
      const bias = parts[1];
      const regime = parts[2];
      const { data: br } = await supabaseAdmin
        .from("setup_outcomes" as any)
        .select(COLS)
        .eq("ticker", data.ticker)
        .eq("bias", bias)
        .like("setup_fingerprint", `%_${regime}_%`)
        .limit(1000);
      const broad = (br ?? []) as any[];
      if (broad.length > rows.length) {
        rows = broad;
        usedFingerprint = `*_${bias}_${regime}_* (broad)`;
        isFallback = true;
      }
    }

    if (!rows.length) {
      const empty = EMPTY(data.fingerprint, data.ticker);
      return empty;
    }

    // For win/loss we use the side aligned with the fingerprint's bias when known.
    const biasPart = data.fingerprint.split("_")[1];
    const useCall = biasPart === "Bullish";
    const usePut = biasPart === "Bearish";

    let wins = 0;
    let losses = 0;
    let counted = 0;
    for (const r of rows) {
      let success: boolean | null = null;
      if (useCall) success = r.call_success;
      else if (usePut) success = r.put_success;
      else {
        // Neutral: count as a win if either side succeeded
        success =
          r.call_success === true || r.put_success === true
            ? true
            : r.call_success === false && r.put_success === false
              ? false
              : null;
      }
      if (success === null) continue;
      counted += 1;
      if (success) wins += 1;
      else losses += 1;
    }

    const moves = rows.map((r) => Number(r.move_pct)).filter((v) => isFinite(v));
    const favs = rows.map((r) => Number(r.favorable_excursion_pct)).filter((v) => isFinite(v));
    const advs = rows.map((r) => Number(r.adverse_excursion_pct)).filter((v) => isFinite(v));
    const bestPct = moves.length ? Math.max(...moves) : null;
    const worstPct = moves.length ? Math.min(...moves) : null;

    function targetStats(hitKey: string, minKey: string) {
      const hits = rows.filter((r) => r[hitKey] === true).length;
      const total = rows.filter((r) => r[hitKey] === true || r[hitKey] === false).length;
      const minutes = avg(rows.filter((r) => r[hitKey] === true).map((r) => Number(r[minKey])));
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

    // First-target time = the smallest of the 4 minutes-to-target per row, then averaged.
    const firstTargetMinutes = rows
      .map((r) => {
        const xs = [
          r.minutes_to_gamma_wall,
          r.minutes_to_magnet,
          r.minutes_to_call_wall,
          r.minutes_to_put_wall,
        ]
          .map(Number)
          .filter((v) => isFinite(v) && v >= 0);
        return xs.length ? Math.min(...xs) : null;
      })
      .filter((v): v is number => v != null);
    const avgMinutesToFirstTarget = firstTargetMinutes.length
      ? Math.round(firstTargetMinutes.reduce((a, b) => a + b, 0) / firstTargetMinutes.length)
      : null;

    const winRate = rate(wins, counted);
    const lossRate = rate(losses, counted);
    const matches = rows.length;
    const quality = classifyQuality(counted || matches);

    // Verdict — only meaningful when sample size is adequate.
    let verdict: HistoricalSetupMatches["verdict"] = "Unknown";
    if (quality !== "Insufficient" && winRate != null) {
      if (winRate >= 60) verdict = "Favorable";
      else if (winRate <= 40) verdict = "Unfavorable";
      else verdict = "Mixed";
    }

    // Confidence adjustment — only applied with sufficient sample.
    let confidenceAdjustment = 0;
    if (quality === "Moderate" || quality === "High") {
      const base = winRate ?? 50;
      // Map 30% → -15, 50% → 0, 75%+ → +15 (clamped).
      const delta = Math.max(-15, Math.min(15, Math.round((base - 50) * 0.6)));
      confidenceAdjustment = quality === "High" ? delta : Math.round(delta * 0.5);
    }

    return {
      fingerprint: isFallback ? usedFingerprint : data.fingerprint,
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
    };
  });
