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
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("snapshots" as any).insert(data);
    if (error) throw new Error(error.message);
    return { ok: true };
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
      .limit(60);
    if (error) throw new Error(error.message);
    return rows as any[];
  });
