// Background Net GEX threshold monitor. Called every minute by the database
// scheduler. Uses the same chain loader + aggregateIntraday() strike table as
// the on-screen monitor and the same 3-state machine (POS / NORMAL / NEG).
// Each phone subscription keeps its own per-strike state in the database, so a
// push is sent only when a strike changes state — never on every refresh.

import { createFileRoute } from "@tanstack/react-router";
import { fetchIntradayChain, type IntradayChain } from "@/lib/intraday-chain.functions";
import { aggregateIntraday, dteFromIso, MAX_DTE } from "@/lib/intraday-walls";
import { formatGEX } from "@/lib/gex-engine";

type State = "POS" | "NORMAL" | "NEG";
const STALE_MS = 15 * 60_000;
const stateOf = (n: number, th: number): State => (n > th ? "POS" : n < -th ? "NEG" : "NORMAL");
const fmtNet = (n: number) => `${n >= 0 ? "+" : "-"}$${formatGEX(Math.abs(n))}`;

async function loadAgg(inst: "SPY" | "SPX") {
  const base = await fetchIntradayChain({ data: { inst } });
  const extras = await Promise.all(
    base.expirations
      .filter((e) => e !== base.expiration && dteFromIso(e) >= 0 && dteFromIso(e) <= MAX_DTE)
      .map((e) => fetchIntradayChain({ data: { inst, expiration: e } }).catch(() => null)),
  );
  const chains = [base, ...extras.filter(Boolean)] as IntradayChain[];
  if (!base.spot) return null;
  return aggregateIntraday({ chains, spot: base.spot });
}

export const Route = createFileRoute("/api/public/hooks/netgex-push")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { sendWebPush } = await import("@/lib/web-push.server");

        const token = request.headers.get("x-cron-token") ?? "";
        const { data: cfg } = await supabaseAdmin
          .from("project_memory")
          .select("value")
          .eq("key", "netgex_cron_token")
          .maybeSingle();
        const expected = (cfg?.value as { token?: string } | null)?.token;
        if (!expected || token !== expected) return new Response("Unauthorized", { status: 401 });

        const { data: subs } = await supabaseAdmin.from("push_subscriptions").select("*");
        if (!subs?.length) return Response.json({ ok: true, subs: 0 });

        const result: Record<string, unknown> = {};
        for (const inst of ["SPY", "SPX"] as const) {
          const mine = subs.filter((s) => s.inst === inst);
          if (!mine.length) continue;
          let agg: Awaited<ReturnType<typeof loadAgg>> = null;
          try {
            agg = await loadAgg(inst);
          } catch {
            agg = null;
          }
          const stale = !agg || !agg.marketAsOf || Date.now() - new Date(agg.marketAsOf).getTime() > STALE_MS;
          if (stale) {
            // Pause + drop baselines so recovery never produces false crossings.
            await supabaseAdmin.from("push_subscriptions").update({ states: null }).eq("inst", inst);
            result[inst] = "stale — paused";
            continue;
          }
          let sent = 0;
          for (const sub of mine) {
            const th = Number(sub.threshold_m) * 1e6;
            const prev = (sub.states as Record<string, State> | null) ?? null;
            const next: Record<string, State> = { ...(prev ?? {}) };
            const msgs: { title: string; body: string; tag: string }[] = [];
            for (const r of agg!.inWindow) {
              const s = stateOf(r.netGEX, th);
              const p = prev?.[String(r.strike)];
              if (prev && p && p !== s) {
                const m = Number(sub.threshold_m);
                const lines: string[] = [];
                if (p === "POS") lines.push(`${r.strike} dropped BELOW +$${m}M`);
                if (p === "NEG") lines.push(`${r.strike} moved BACK ABOVE -$${m}M`);
                if (s === "POS") lines.push(`${r.strike} crossed ABOVE +$${m}M`);
                if (s === "NEG") lines.push(`${r.strike} crossed BELOW -$${m}M`);
                msgs.push({
                  title: "NET GEX ALERT",
                  body: `${inst} ${lines.join(" · ")}\nCurrent Net GEX: ${fmtNet(r.netGEX)}`,
                  tag: `${inst}-${r.strike}-${Date.now()}`,
                });
              }
              next[String(r.strike)] = s;
            }
            let gone = false;
            for (const msg of msgs) {
              try {
                const status = await sendWebPush(sub, msg);
                if (status === 404 || status === 410) gone = true;
                else if (status < 300) sent++;
              } catch {
                /* try next tick */
              }
            }
            if (gone) await supabaseAdmin.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
            else
              await supabaseAdmin
                .from("push_subscriptions")
                .update({ states: next, ...(msgs.length ? { last_sent_at: new Date().toISOString() } : {}) })
                .eq("endpoint", sub.endpoint);
          }
          result[inst] = { subs: mine.length, sent };
        }
        return Response.json({ ok: true, ...result });
      },
    },
  },
});
