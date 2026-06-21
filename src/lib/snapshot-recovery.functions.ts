import { createServerFn } from "@tanstack/react-start";
import { fetchOptions } from "@/lib/options.functions";
import { saveSnapshot } from "@/lib/snapshots.functions";

const FULL_DAY_HOLIDAYS = new Set<string>([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
]);
const EARLY_CLOSE = new Set<string>(["2026-11-27", "2026-12-24"]);

function withinWindow(now: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short", hour: "2-digit", minute: "2-digit",
    year: "numeric", month: "2-digit", day: "2-digit", hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  if (["Sat", "Sun"].includes(get("weekday"))) return false;
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  if (FULL_DAY_HOLIDAYS.has(date)) return false;
  const mins = Number(get("hour")) * 60 + Number(get("minute"));
  const close = EARLY_CLOSE.has(date) ? 12 * 60 : 15 * 60;
  return mins >= 8 * 60 + 30 && mins <= close;
}

function topPicks(arr: { strike: number }[] | undefined, n: number): number[] {
  return (arr ?? []).slice(0, n).map((x) => x.strike);
}

/**
 * Self-healing snapshot: if we're inside the trading window and the last
 * snapshot is older than `staleMinutes`, capture a fresh snapshot now to
 * fill the missing block. Returns whether a recovery occurred.
 */
export const attemptSnapshotRecovery = createServerFn({ method: "POST" })
  .inputValidator((d: { ticker?: string; staleMinutes?: number } = {}) => d)
  .handler(async ({ data }) => {
    const ticker = (data.ticker ?? "SPY").toUpperCase();
    const staleMin = data.staleMinutes ?? 8;
    const now = new Date();
    if (!withinWindow(now)) {
      return { attempted: false, recovered: false, reason: "outside-window" as const };
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: last } = await supabaseAdmin
      .from("snapshots" as any)
      .select("created_at")
      .eq("ticker", ticker)
      .order("created_at", { ascending: false })
      .limit(1);
    const lastTs = (last as any[] | null)?.[0]?.created_at;
    const ageMin = lastTs
      ? (now.getTime() - new Date(lastTs).getTime()) / 60000
      : Infinity;
    if (ageMin < staleMin) {
      return { attempted: false, recovered: false, reason: "fresh" as const, ageMinutes: Math.round(ageMin) };
    }
    try {
      const opts = await fetchOptions({ data: { ticker } });
      const saved = await saveSnapshot({
        data: {
          ticker: opts.ticker,
          expiration: opts.expiration,
          current_price: opts.price,
          call_wall: opts.callWall,
          put_wall: opts.putWall,
          oi_magnet: opts.oiMagnet,
          gamma_wall: opts.gammaWall,
          gamma_magnet: opts.gammaMagnet,
          expected_move: null,
          supports: topPicks(opts.topSupports, 5),
          resistances: topPicks(opts.topResistances, 5),
          vwap: null,
        },
      });
      return {
        attempted: true,
        recovered: true,
        reason: "ok" as const,
        bucket_ts: (saved as { bucket_ts: string }).bucket_ts,
        ageMinutes: isFinite(ageMin) ? Math.round(ageMin) : null,
      };
    } catch (e: any) {
      return {
        attempted: true,
        recovered: false,
        reason: "fetch-failed" as const,
        error: e?.message ?? String(e),
      };
    }
  });
