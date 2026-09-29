// SPREAD CHAIN LOADER — used only by the "Probable Institutional Spread
// Structures" section. Wraps the existing chain sources and adds a per-day OI
// snapshot so strike-level OI CHANGES (today vs previous stored day) can be
// measured. It never alters the data used by any other section.

import { createServerFn } from "@tanstack/react-start";
import { fetchOptions } from "@/lib/options.functions";
import { fetchCboeSpxChain } from "@/lib/cboe.functions";

export type SpreadStrike = {
  strike: number;
  callOI: number | null;
  putOI: number | null;
  prevCallOI: number | null;
  prevPutOI: number | null;
  prevCallVol: number | null;
  prevPutVol: number | null;
  prevCallGex: number | null;
  prevPutGex: number | null;
  callVol: number;
  putVol: number;
  callMid: number;
  putMid: number;
  callGamma: number;
  putGamma: number;
  /** Source provides a blended midpoint or last price, not a verified bid/ask pair. */
  callBid: number | null;
  callAsk: number | null;
  putBid: number | null;
  putAsk: number | null;
};

export type SpreadChain = {
  inst: "SPY" | "SPX";
  expiration: string;
  expirations: string[];
  spot: number;
  strikes: SpreadStrike[];
  hasRealOI: boolean;
  prevDate: string | null;
  asOf: string;
  snapshotStored: boolean;
};

type DaySnap = { date: string; asOf?: string; oi: Record<string, [number, number]>; entries?: Record<string, { call: { oi: number; vol: number; gex: number }; put: { oi: number; vol: number; gex: number } }> };

const ctDate = (d = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(d);

export const fetchSpreadChain = createServerFn({ method: "GET" })
  .inputValidator((d: { inst: "SPY" | "SPX"; expiration?: string }) => ({
    inst: d.inst === "SPX" ? ("SPX" as const) : ("SPY" as const),
    expiration: d.expiration || undefined,
  }))
  .handler(async ({ data }): Promise<SpreadChain> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const chain =
      data.inst === "SPY"
        ? await fetchOptions({ data: { ticker: "SPY", expiration: data.expiration } })
        : await fetchCboeSpxChain({ data: { expiration: data.expiration } });

    const asOf = chain.localFetchTimestamp ?? chain.providerTimestamp ?? chain.cachedAt ?? new Date().toISOString();
    const hasRealOI =
      chain.oiSource !== "proxy-premium" && chain.strikes.some((s) => (s.callOI ?? 0) > 0 || (s.putOI ?? 0) > 0);

    const prefix = `SPREAD_OI:${data.inst}:${chain.expiration}:`;
    const today = ctDate();
    let prev: DaySnap | null = null;
    let snapshotStored = false;
    try {
      const { data: rows } = await supabaseAdmin
        .from("options_cache" as any)
        .select("cache_key, data")
        .like("cache_key", `${prefix}%`)
        .lt("cache_key", `${prefix}${today}`)
        .order("cache_key", { ascending: false })
        .limit(1);
      const r = (rows as any[])?.[0];
      if (r?.data?.oi) prev = r.data as DaySnap;
    } catch {
      /* ignore */
    }

    if (hasRealOI) {
      const oi: Record<string, [number, number]> = {};
      const entries: NonNullable<DaySnap["entries"]> = {};
      for (const s of chain.strikes) oi[String(s.strike)] = [s.callOI ?? 0, s.putOI ?? 0];
      for (const s of chain.strikes) entries[String(s.strike)] = {
        call: { oi: s.callOI ?? 0, vol: s.callVol ?? 0, gex: (s.callOI ?? 0) * (s.callGamma ?? 0) * 100 * chain.price },
        put: { oi: s.putOI ?? 0, vol: s.putVol ?? 0, gex: -(s.putOI ?? 0) * (s.putGamma ?? 0) * 100 * chain.price },
      };
      try {
        const { error } = await supabaseAdmin
          .from("options_cache" as any)
          .upsert({ cache_key: `${prefix}${today}`, data: { date: today, asOf, oi, entries }, updated_at: asOf });
        snapshotStored = !error;
      } catch {
        /* best-effort */
      }
    }

    const strikes: SpreadStrike[] = chain.strikes.map((s) => {
      const p = prev?.oi[String(s.strike)];
      return {
        strike: s.strike,
        callOI: hasRealOI ? (s.callOI ?? 0) : null,
        putOI: hasRealOI ? (s.putOI ?? 0) : null,
        prevCallOI: p ? p[0] : null,
        prevPutOI: p ? p[1] : null,
        prevCallVol: prev?.entries?.[String(s.strike)]?.call.vol ?? null,
        prevPutVol: prev?.entries?.[String(s.strike)]?.put.vol ?? null,
        prevCallGex: prev?.entries?.[String(s.strike)]?.call.gex ?? null,
        prevPutGex: prev?.entries?.[String(s.strike)]?.put.gex ?? null,
        callVol: s.callVol ?? 0,
        putVol: s.putVol ?? 0,
        callMid: s.callMid ?? 0,
        putMid: s.putMid ?? 0,
        callGamma: s.callGamma ?? 0,
        putGamma: s.putGamma ?? 0,
        callBid: null,
        callAsk: null,
        putBid: null,
        putAsk: null,
      };
    });

    return {
      inst: data.inst,
      expiration: chain.expiration,
      expirations: (chain.expirations ?? []).map((e) => e.date),
      spot: chain.price,
      strikes,
      hasRealOI,
      prevDate: prev?.date ?? null,
      asOf,
      snapshotStored,
    };
  });
