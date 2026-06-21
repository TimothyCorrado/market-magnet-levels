import { createServerFn } from "@tanstack/react-start";

export type SetupOutcomeRow = {
  id: string;
  trade_date: string;
  ticker: string;
  day_type: string | null;
  gamma_regime: string | null;
  wall_migration_score: number | null;
  wall_migration_class: string | null;
  gamma_migration_score: number | null;
  gamma_migration_class: string | null;
  call_grade: string | null;
  put_grade: string | null;
  call_score: number | null;
  put_score: number | null;
  institutional_gravity: number | null;
  top_confluence_strike: number | null;
  top_confluence_score: number | null;
  open_price: number;
  close_price: number;
  high_price: number | null;
  low_price: number | null;
  call_success: boolean | null;
  put_success: boolean | null;
  favorable_excursion_pct: number | null;
  adverse_excursion_pct: number | null;
  move_pct: number | null;
  created_at: string;
  updated_at: string;
  // Historical Setup Analytics v1
  setup_fingerprint: string | null;
  bias: string | null;
  spx_confirm_strength: string | null;
  position_vs_gamma: string | null;
  position_vs_magnet: string | null;
  wall_agreement_score: number | null;
  trade_quality_score: number | null;
  confidence_score: number | null;
  target_hit_gamma_wall: boolean | null;
  target_hit_magnet: boolean | null;
  target_hit_call_wall: boolean | null;
  target_hit_put_wall: boolean | null;
  minutes_to_gamma_wall: number | null;
  minutes_to_magnet: number | null;
  minutes_to_call_wall: number | null;
  minutes_to_put_wall: number | null;
  futures_overnight_pct: number | null;
  futures_score: number | null;
  futures_state: string | null;
};

export const upsertSetupOutcome = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      trade_date: string;
      ticker: string;
      day_type: string | null;
      gamma_regime: string | null;
      wall_migration_score: number | null;
      wall_migration_class: string | null;
      gamma_migration_score: number | null;
      gamma_migration_class: string | null;
      call_grade: string | null;
      put_grade: string | null;
      call_score: number | null;
      put_score: number | null;
      institutional_gravity: number | null;
      top_confluence_strike: number | null;
      top_confluence_score: number | null;
      open_price: number;
      close_price: number;
      high_price: number | null;
      low_price: number | null;
      call_success: boolean | null;
      put_success: boolean | null;
      favorable_excursion_pct: number | null;
      adverse_excursion_pct: number | null;
      move_pct: number | null;
      // Historical Setup Analytics v1 (all optional — older callers still work)
      setup_fingerprint?: string | null;
      bias?: string | null;
      spx_confirm_strength?: string | null;
      position_vs_gamma?: string | null;
      position_vs_magnet?: string | null;
      wall_agreement_score?: number | null;
      trade_quality_score?: number | null;
      confidence_score?: number | null;
      target_hit_gamma_wall?: boolean | null;
      target_hit_magnet?: boolean | null;
      target_hit_call_wall?: boolean | null;
      target_hit_put_wall?: boolean | null;
      minutes_to_gamma_wall?: number | null;
      minutes_to_magnet?: number | null;
      minutes_to_call_wall?: number | null;
      minutes_to_put_wall?: number | null;
      // Futures Confirmation Engine v1
      futures_overnight_pct?: number | null;
      futures_score?: number | null;
      futures_state?: string | null;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .upsert({ ...data, updated_at: new Date().toISOString() }, { onConflict: "ticker,trade_date" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const listSetupOutcomes = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({ ticker: d.ticker.toUpperCase() }))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from("setup_outcomes" as any)
      .select("*")
      .eq("ticker", data.ticker)
      .order("trade_date", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return ((rows ?? []) as unknown) as SetupOutcomeRow[];
  });

