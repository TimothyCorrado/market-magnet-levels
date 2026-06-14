import { createServerFn } from "@tanstack/react-start";

export const saveSnapshot = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      ticker: string;
      expiration: string;
      current_price: number;
      call_wall: number | null;
      put_wall: number | null;
      oi_magnet: number | null;
      gamma_wall: number | null;
      gamma_magnet: number | null;
      expected_move?: number | null;
      supports?: number[] | null;
      resistances?: number[] | null;
      vwap?: number | null;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // 5-minute bucket
    const now = Date.now();
    const bucketMs = Math.floor(now / (5 * 60_000)) * 5 * 60_000;
    const bucket_ts = new Date(bucketMs).toISOString();
    const payload = {
      ticker: data.ticker,
      expiration: data.expiration,
      current_price: data.current_price,
      call_wall: data.call_wall,
      put_wall: data.put_wall,
      oi_magnet: data.oi_magnet,
      gamma_wall: data.gamma_wall,
      gamma_magnet: data.gamma_magnet,
      expected_move: data.expected_move ?? null,
      supports: (data.supports ?? null) as any,
      resistances: (data.resistances ?? null) as any,
      vwap: data.vwap ?? null,
      bucket_ts,
    };
    const { error } = await supabaseAdmin
      .from("snapshots" as any)
      .upsert(payload, { onConflict: "ticker,expiration,bucket_ts" });
    if (error) throw new Error(error.message);
    return { ok: true, bucket_ts };
  });

export const listSnapshots = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({ ticker: d.ticker.toUpperCase() }))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from("snapshots" as any)
      .select("*")
      .eq("ticker", data.ticker)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    return rows as any[];
  });
