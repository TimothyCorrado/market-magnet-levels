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
