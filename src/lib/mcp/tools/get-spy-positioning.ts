import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";

export default defineTool({
  name: "get_spy_positioning",
  title: "Get SPY institutional positioning",
  description:
    "Fetch the current SPY option chain from Yahoo Finance for a given expiration and return OI-based Call Wall, Put Wall, and Magnet, plus the Gamma Wall and Gamma Flip strike.",
  inputSchema: {
    expiration: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("Expiration date in YYYY-MM-DD. Omit for the nearest SPY expiration."),
    window_pct: z
      .number()
      .min(0.005)
      .max(0.2)
      .optional()
      .describe("Active-window half-width around spot (fraction, e.g. 0.02 = ±2%). Default 0.02."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  handler: async ({ expiration, window_pct }) => {
    const { fetchOptions } = await import("@/lib/options.functions");
    const { computeGEX, computeOIWalls } = await import("@/lib/gex-engine");

    const chain = await fetchOptions({ data: { ticker: "SPY", expiration } });
    const gex = computeGEX(chain, chain.price);
    const win = window_pct ?? 0.02;
    const active = computeOIWalls(chain.strikes, chain.price, win);
    const structural = computeOIWalls(chain.strikes, chain.price, null);

    const payload = {
      symbol: "SPY",
      spot: chain.price,
      expiration: chain.expiration,
      strike_count: chain.strikes.length,
      active_window_pct: win,
      levels: {
        active: {
          call_wall: active.callWall,
          put_wall: active.putWall,
          magnet: active.magnet,
        },
        structural: {
          call_wall: structural.callWall,
          put_wall: structural.putWall,
          magnet: structural.magnet,
        },
        gamma_wall: gex.gammaWall,
        gamma_flip: gex.gammaFlip,
      },
      source: "Yahoo Finance options",
    };

    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  },
});
