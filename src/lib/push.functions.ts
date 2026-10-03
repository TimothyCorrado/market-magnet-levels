import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const subSchema = z.object({
  endpoint: z.string().url().max(1000).startsWith("https://"),
  p256dh: z.string().min(20).max(200),
  auth: z.string().min(8).max(100),
  inst: z.enum(["SPY", "SPX"]),
  thresholdM: z.number().min(1).max(100000),
});

export const savePushSubscription = createServerFn({ method: "POST" })
  .inputValidator((d) => subSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing } = await supabaseAdmin
      .from("push_subscriptions")
      .select("inst, threshold_m, states")
      .eq("endpoint", data.endpoint)
      .maybeSingle();
    // Changing instrument/threshold resets the baseline (no false alerts).
    const keep = existing && existing.inst === data.inst && Number(existing.threshold_m) === data.thresholdM;
    const { error } = await supabaseAdmin.from("push_subscriptions").upsert({
      endpoint: data.endpoint,
      p256dh: data.p256dh,
      auth: data.auth,
      inst: data.inst,
      threshold_m: data.thresholdM,
      states: keep ? existing!.states : null,
      updated_at: new Date().toISOString(),
    });
    if (error) throw new Error("Could not save subscription");
    return { ok: true };
  });

export const removePushSubscription = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ endpoint: z.string().url().max(1000) }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("push_subscriptions").delete().eq("endpoint", data.endpoint);
    return { ok: true };
  });
