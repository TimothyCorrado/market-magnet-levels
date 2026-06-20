import { createFileRoute } from "@tanstack/react-router";
import { fetchOptions } from "@/lib/options.functions";
import { saveSnapshot } from "@/lib/snapshots.functions";

// Default tickers tracked by the backend snapshot collector.
const DEFAULT_TICKERS = ["SPY", "QQQ"];

// Trading hours gate: Monday–Friday, 8:30 AM – 3:00 PM Central Time.
function isWithinCollectionWindow(now: Date): boolean {
  // Use America/Chicago to derive parts (handles DST automatically).
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = get("weekday"); // Mon, Tue, ...
  if (["Sat", "Sun"].includes(weekday)) return false;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const mins = hour * 60 + minute;
  return mins >= 8 * 60 + 30 && mins <= 15 * 60; // 8:30 – 15:00 CT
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
