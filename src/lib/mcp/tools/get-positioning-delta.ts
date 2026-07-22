import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";

export default defineTool({
  name: "get_positioning_delta",
  title: "Get institutional positioning delta",
  description:
    "Compare today's most recent SPX or SPY chain snapshot to the most recent prior-day snapshot. Returns per-strike changes in call OI, put OI, and net GEX, restricted to strikes within window_pct of spot. Falls back through exact-expiration → prior trading day → latest historical snapshot. Requires prior snapshots to exist in the database.",
  inputSchema: {
    symbol: z.enum(["SPX", "SPY"]).describe("Symbol to compare."),
    window_pct: z
      .number()
      .min(0.005)
      .max(0.2)
      .optional()
      .describe("Half-width around spot for the strikes returned (fraction, default 0.02 = ±2%)."),
    max_rows: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("Cap on returned strike rows. Default 40."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ symbol, window_pct, max_rows }) => {
    const { getPositioningDiff } = await import("@/lib/positioning.functions");
    const diff = await getPositioningDiff({ data: { symbol } });

    if (!diff.hasPrior) {
      const msg = "No previous snapshot available yet. Positioning changes will appear after the next trading day.";
      return {
        content: [{ type: "text", text: msg }],
        structuredContent: { symbol, hasPrior: false, message: msg },
      };
    }

    const today = diff.today[0];
    const prior = diff.prior[0];
    const spot = today?.spot ?? null;
    const win = window_pct ?? 0.02;
    const cap = max_rows ?? 40;

    const priorByStrike = new Map<number, (typeof prior.strikes)[number]>();
    for (const s of prior.strikes) priorByStrike.set(s.k, s);

    const rows = today.strikes
      .filter((s) => (spot == null ? true : Math.abs(s.k - spot) <= spot * win))
      .map((cur) => {
        const p = priorByStrike.get(cur.k);
        return {
          strike: cur.k,
          call_oi_now: cur.co,
          call_oi_prev: p?.co ?? 0,
          call_oi_delta: cur.co - (p?.co ?? 0),
          put_oi_now: cur.po,
          put_oi_prev: p?.po ?? 0,
          put_oi_delta: cur.po - (p?.po ?? 0),
          net_gex_now: cur.ng,
          net_gex_prev: p?.ng ?? 0,
          net_gex_delta: cur.ng - (p?.ng ?? 0),
        };
      })
      .sort(
        (a, b) =>
          Math.abs(b.call_oi_delta) + Math.abs(b.put_oi_delta) -
          (Math.abs(a.call_oi_delta) + Math.abs(a.put_oi_delta)),
      )
      .slice(0, cap);

    const payload = {
      symbol,
      spot,
      latest_date: diff.latestDate,
      prior_date: diff.priorDate,
      prior_is_daily_close: diff.priorIsDailyClose,
      comparison_mode: diff.comparisonMode,
      comparison_label: diff.comparisonLabel,
      window_pct: win,
      rows,
    };

    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  },
});
