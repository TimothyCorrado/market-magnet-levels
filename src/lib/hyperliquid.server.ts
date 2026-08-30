// Hyperliquid HIP-3 "xyz" perp dex — 24/7 equity/index perpetuals.
// Used as an extended-hours sentiment proxy for the S&P 500 and NVDA when
// US cash markets are closed. Public, unauthenticated read-only endpoint.

export type PerpCtx = {
  name: string;
  mark: number | null;
  oracle: number | null;
  prevDayPx: number | null;
  changePct: number | null;
  /** Mark vs oracle, in %. Positive = perps bid above spot reference. */
  premiumPct: number | null;
  fundingHourly: number | null;
  fundingAnnualPct: number | null;
  openInterest: number | null;
  dayNotionalVolume: number | null;
};

const API = "https://api.hyperliquid.xyz/info";

const n = (v: unknown): number | null => {
  const x = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return isFinite(x) ? x : null;
};

/** Fetch asset contexts for the given HIP-3 perp names (e.g. "xyz:SP500"). */
export async function fetchHlPerps(names: string[]): Promise<Record<string, PerpCtx>> {
  const out: Record<string, PerpCtx> = {};
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" }),
    });
    if (!res.ok) return out;
    const json = (await res.json()) as any;
    const universe: any[] = json?.[0]?.universe ?? [];
    const ctxs: any[] = json?.[1] ?? [];
    for (const name of names) {
      const i = universe.findIndex((u) => u?.name === name);
      if (i < 0) continue;
      const c = ctxs[i];
      if (!c) continue;
      const mark = n(c.markPx ?? c.midPx);
      const oracle = n(c.oraclePx);
      const prev = n(c.prevDayPx);
      const funding = n(c.funding);
      out[name] = {
        name,
        mark,
        oracle,
        prevDayPx: prev,
        changePct: mark != null && prev ? ((mark - prev) / prev) * 100 : null,
        premiumPct: mark != null && oracle ? ((mark - oracle) / oracle) * 100 : null,
        fundingHourly: funding,
        fundingAnnualPct: funding != null ? funding * 24 * 365 * 100 : null,
        openInterest: n(c.openInterest),
        dayNotionalVolume: n(c.dayNtlVlm),
      };
    }
  } catch {
    /* best effort */
  }
  return out;
}
