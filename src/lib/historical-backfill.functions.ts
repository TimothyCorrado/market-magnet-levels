import { createServerFn } from "@tanstack/react-start";

/**
 * Historical Backfill Engine v1
 *
 * Accelerates Market Walls intelligence by reconstructing approximate
 * setups and outcomes for the last N trading days from public OHLC bars.
 *
 * Strategy (since historical OI is not publicly available):
 *  - Pull daily OHLC for the ticker from Yahoo (no auth required).
 *  - Reconstruct an approximate wall structure for each day:
 *      Gamma Wall / Magnet  = round(open)            (SPY $1 strikes)
 *      Call Wall            = round(open * 1.015)    (~+1.5% IV-implied)
 *      Put Wall             = round(open * 0.985)    (~-1.5%)
 *  - Derive bias / regime / grade from intraday range vs. directional move.
 *  - Score outcome targets vs. those reconstructed walls.
 *  - Persist into `setup_outcomes` flagged `day_type = "backfill_v1"`.
 *
 * Confidence: APPROXIMATED — real OI data is not available historically,
 * so wall locations are statistical estimates, not measured institutional
 * positioning. Surfaced in the AI Review Package so downstream consumers
 * can weight live vs. backfilled rows differently.
 */

export type BackfillResult = {
  processed: number;
  inserted: number;
  skipped: number;
  ticker: string;
  rangeDays: number;
  oldestDate: string | null;
  newestDate: string | null;
  confidence: "Approximated" | "High";
  notes: string;
};

export type BackfillStatus = {
  totalOutcomes: number;
  backfilledOutcomes: number;
  liveOutcomes: number;
  tradingDaysProcessed: number;
  oldestDate: string | null;
  newestDate: string | null;
  fingerprintsGenerated: number;
  uniqueFingerprints: number;
  regimes: Record<string, number>;
  biases: Record<string, number>;
  coverage30d: number;
  coverage90d: number;
  coverage180d: number;
  estimatedMatchesAvailable: number;
  dataQuality: "Approximated" | "Mixed" | "Live";
};

function classifyRegime(rangePct: number, movePct: number, close: number): string {
  const closeNearRound = Math.abs(close - Math.round(close)) < 0.15;
  if (closeNearRound && rangePct < 1.0) return "Gamma Pinning";
  if (rangePct > 1.2 && Math.abs(movePct) > 0.6)
    return movePct > 0 ? "Trend Up" : "Trend Down";
  if (rangePct > 1.8 && Math.abs(movePct) > 1.2) return "Breakout";
  if (rangePct < 0.6) return "Range";
  return "Mixed";
}

function classifyGrade(rangePct: number, movePct: number): "A" | "B" | "C" | "D" {
  const m = Math.abs(movePct);
  if (rangePct > 1.5 && m > 0.7) return "A";
  if (rangePct > 1.0 && m > 0.4) return "B";
  if (rangePct > 0.5) return "C";
  return "D";
}

export const runHistoricalBackfill = createServerFn({ method: "POST" })
  .inputValidator(
    (d: { tradingDays?: number; ticker?: string }) => ({
      tradingDays: Math.max(5, Math.min(365, d.tradingDays ?? 30)),
      ticker: (d.ticker ?? "SPY").toUpperCase(),
    }),
  )
  .handler(async ({ data }): Promise<BackfillResult> => {
    const range =
      data.tradingDays > 180 ? "1y" :
      data.tradingDays > 90  ? "6mo" :
      data.tradingDays > 30  ? "3mo" : "2mo";

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(data.ticker)}?range=${range}&interval=1d`;
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Market-Walls Backfill)" },
    });
    if (!r.ok) throw new Error(`Yahoo chart fetch failed: ${r.status}`);
    const j: any = await r.json();
    const result = j?.chart?.result?.[0];
    if (!result) throw new Error("No chart data returned");

    const ts: number[] = result.timestamp ?? [];
    const q = result.indicators?.quote?.[0] ?? {};
    const opens: number[] = q.open ?? [];
    const closes: number[] = q.close ?? [];
    const highs: number[] = q.high ?? [];
    const lows: number[] = q.low ?? [];

    const rows: any[] = [];
    const start = Math.max(0, ts.length - data.tradingDays);

    for (let i = start; i < ts.length; i++) {
      const open = opens[i], close = closes[i], high = highs[i], low = lows[i];
      if (![open, close, high, low].every((v) => typeof v === "number" && isFinite(v))) continue;

      const trade_date = new Date(ts[i] * 1000).toISOString().slice(0, 10);
      const movePct = ((close - open) / open) * 100;
      const rangePct = ((high - low) / open) * 100;

      const bias: "Bullish" | "Bearish" | "Neutral" =
        movePct > 0.3 ? "Bullish" : movePct < -0.3 ? "Bearish" : "Neutral";
      const regime = classifyRegime(rangePct, movePct, close);
      const grade = classifyGrade(rangePct, movePct);

      // Approximate wall structure
      const gammaWall = Math.round(open);
      const magnet = gammaWall;
      const callWall = Math.round(open * 1.015);
      const putWall = Math.round(open * 0.985);

      const posVsGamma: "Above" | "Below" | "At" =
        open > gammaWall + 0.05 ? "Above" :
        open < gammaWall - 0.05 ? "Below" : "At";
      const posTag =
        posVsGamma === "Above" ? "AboveGamma" :
        posVsGamma === "Below" ? "BelowGamma" : "AtGamma";

      const regimeTag = regime.replace(/\s+/g, "");
      const fingerprint = `${grade}_${bias}_${regimeTag}_${posTag}_NoSPX`;

      const favPct = ((high - open) / open) * 100;
      const advPct = ((open - low) / open) * 100;

      const callSuccess = close > open;
      const putSuccess = close < open;

      const hitCallWall = high >= callWall;
      const hitPutWall  = low  <= putWall;
      const hitGamma    = low  <= gammaWall && high >= gammaWall;
      const hitMagnet   = low  <= magnet    && high >= magnet;

      // Synthetic agreement / quality / confidence — flagged as backfill.
      const wallAgreement =
        grade === "A" ? 7.5 : grade === "B" ? 6.5 : grade === "C" ? 5.5 : 4.5;
      const tradeQuality = Math.max(0, Math.min(100, Math.round(50 + movePct * 10)));
      const confidence = Math.max(0, Math.min(95,
        60 + (grade === "A" ? 15 : grade === "B" ? 8 : grade === "C" ? 0 : -10),
      ));

      rows.push({
        trade_date,
        ticker: data.ticker,
        open_price: open,
        close_price: close,
        high_price: high,
        low_price: low,
        bias,
        gamma_regime: regime,
        call_grade: grade,
        put_grade: grade,
        setup_fingerprint: fingerprint,
        position_vs_gamma: posVsGamma,
        wall_agreement_score: wallAgreement,
        trade_quality_score: tradeQuality,
        confidence_score: confidence,
        call_success: callSuccess,
        put_success: putSuccess,
        favorable_excursion_pct: favPct,
        adverse_excursion_pct: advPct,
        move_pct: movePct,
        target_hit_gamma_wall: hitGamma,
        target_hit_magnet: hitMagnet,
        target_hit_call_wall: hitCallWall,
        target_hit_put_wall: hitPutWall,
        day_type: "backfill_v1",
      });
    }

    if (!rows.length) {
      return {
        processed: 0, inserted: 0, skipped: 0,
        ticker: data.ticker, rangeDays: data.tradingDays,
        oldestDate: null, newestDate: null,
        confidence: "Approximated",
        notes: "No bars returned",
      };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .select("trade_date")
      .eq("ticker", data.ticker);
    const existingDates = new Set(((existing ?? []) as any[]).map((e) => e.trade_date));
    const toInsert = rows.filter((r) => !existingDates.has(r.trade_date));

    if (toInsert.length) {
      const { error } = await supabaseAdmin
        .from("setup_outcomes" as any)
        .insert(toInsert);
      if (error) throw new Error(error.message);
    }

    return {
      processed: rows.length,
      inserted: toInsert.length,
      skipped: rows.length - toInsert.length,
      ticker: data.ticker,
      rangeDays: data.tradingDays,
      oldestDate: rows[0].trade_date,
      newestDate: rows[rows.length - 1].trade_date,
      confidence: "Approximated",
      notes: "Walls approximated from OHLC; live OI not available historically.",
    };
  });

export const fetchBackfillStatus = createServerFn({ method: "POST" })
  .inputValidator((d: { ticker?: string }) => ({ ticker: (d.ticker ?? "SPY").toUpperCase() }))
  .handler(async ({ data }): Promise<BackfillStatus> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .select("trade_date, day_type, setup_fingerprint, gamma_regime, bias")
      .eq("ticker", data.ticker)
      .order("trade_date", { ascending: false })
      .limit(1000);
    const all = (rows ?? []) as any[];
    const back = all.filter((r) => r.day_type === "backfill_v1");
    const live = all.filter((r) => r.day_type !== "backfill_v1");

    const dates = all.map((r) => r.trade_date).filter(Boolean).sort();
    const newestDate = dates.length ? dates[dates.length - 1] : null;
    const oldestDate = dates.length ? dates[0] : null;

    const fps = all.map((r) => r.setup_fingerprint).filter(Boolean);
    const uniqueFps = new Set(fps);

    const regimes: Record<string, number> = {};
    const biases: Record<string, number> = {};
    for (const r of all) {
      if (r.gamma_regime) regimes[r.gamma_regime] = (regimes[r.gamma_regime] ?? 0) + 1;
      if (r.bias) biases[r.bias] = (biases[r.bias] ?? 0) + 1;
    }

    const today = Date.now();
    const within = (days: number) =>
      all.filter((r) => {
        const t = Date.parse(r.trade_date);
        return isFinite(t) && (today - t) / 86400000 <= days;
      }).length;

    const coverage30d  = Math.min(100, Math.round((within(30)  / 21)  * 100));
    const coverage90d  = Math.min(100, Math.round((within(90)  / 63)  * 100));
    const coverage180d = Math.min(100, Math.round((within(180) / 126) * 100));

    // Rough proxy: most-common fingerprint count = matches we can typically learn from.
    const fpCounts: Record<string, number> = {};
    for (const f of fps) fpCounts[f] = (fpCounts[f] ?? 0) + 1;
    const estimatedMatchesAvailable = Math.max(0, ...Object.values(fpCounts));

    const dataQuality: BackfillStatus["dataQuality"] =
      live.length === 0 ? "Approximated" : back.length === 0 ? "Live" : "Mixed";

    return {
      totalOutcomes: all.length,
      backfilledOutcomes: back.length,
      liveOutcomes: live.length,
      tradingDaysProcessed: new Set(dates).size,
      oldestDate,
      newestDate,
      fingerprintsGenerated: fps.length,
      uniqueFingerprints: uniqueFps.size,
      regimes,
      biases,
      coverage30d,
      coverage90d,
      coverage180d,
      estimatedMatchesAvailable,
      dataQuality,
    };
  });
