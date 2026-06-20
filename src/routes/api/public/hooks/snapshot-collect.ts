import { createFileRoute } from "@tanstack/react-router";
import { fetchOptions } from "@/lib/options.functions";
import { saveSnapshot } from "@/lib/snapshots.functions";

// Default tickers tracked by the backend snapshot collector.
const DEFAULT_TICKERS = ["SPY", "QQQ"];

// NYSE full-day closures (keep in sync with src/lib/snapshot-health.functions.ts)
const FULL_DAY_HOLIDAYS = new Set<string>([
  "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18",
  "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27",
  "2025-12-25",
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);
const EARLY_CLOSE = new Set<string>([
  "2025-07-03", "2025-11-28", "2025-12-24",
  "2026-11-27", "2026-12-24",
  "2027-11-26",
]);

// Trading hours gate: Mon–Fri, 8:30 AM – 3:00 PM CT (12:00 PM CT on early-close days), excluding holidays.
function isWithinCollectionWindow(now: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = get("weekday");
  if (["Sat", "Sun"].includes(weekday)) return false;
  const dateStr = `${get("year")}-${get("month")}-${get("day")}`;
  if (FULL_DAY_HOLIDAYS.has(dateStr)) return false;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const mins = hour * 60 + minute;
  const closeMins = EARLY_CLOSE.has(dateStr) ? 12 * 60 : 15 * 60;
  return mins >= 8 * 60 + 30 && mins <= closeMins;
}

function topPicks(
  arr: { strike: number; oi: number }[] | undefined,
  n: number,
): number[] {
  return (arr ?? []).slice(0, n).map((x) => x.strike);
}

export const Route = createFileRoute("/api/public/hooks/snapshot-collect")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const now = new Date();
        let tickers = DEFAULT_TICKERS;
        let force = false;
        try {
          const body = (await request.json()) as {
            tickers?: string[];
            force?: boolean;
          };
          if (Array.isArray(body?.tickers) && body.tickers.length > 0) {
            tickers = body.tickers.map((t) => String(t).toUpperCase());
          }
          if (body?.force) force = true;
        } catch {
          // empty/invalid body is fine — use defaults
        }

        if (!force && !isWithinCollectionWindow(now)) {
          return Response.json({
            ok: true,
            skipped: true,
            reason: "Outside 8:30 AM – 3:00 PM CT trading window",
            ts: now.toISOString(),
          });
        }

        const results: Array<{
          ticker: string;
          ok: boolean;
          bucket_ts?: string;
          error?: string;
        }> = [];

        for (const ticker of tickers) {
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
            results.push({
              ticker,
              ok: true,
              bucket_ts: (saved as { bucket_ts: string }).bucket_ts,
            });
          } catch (e: unknown) {
            results.push({
              ticker,
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            });
          }
        }

        return Response.json({
          ok: true,
          ts: now.toISOString(),
          results,
        });
      },

      GET: async () => {
        // Lightweight health probe — useful for manual ping / uptime monitors.
        return Response.json({
          ok: true,
          ts: new Date().toISOString(),
          info: "POST to trigger snapshot collection. Auto-runs every 5 min during 8:30 AM – 3:00 PM CT on weekdays.",
        });
      },
    },
  },
});
