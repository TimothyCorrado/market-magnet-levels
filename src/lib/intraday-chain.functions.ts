// INTRADAY CHAIN LOADER
//
// One server function per (instrument, expiration). It wraps the existing
// chain sources (Yahoo for SPY, CBOE delayed quotes for SPX) and adds the
// piece the wall engine needs: OPEN INTEREST IS NOT LIVE.
//
// OI handling contract:
//   • A chain that reports at least one positive OI value is an authoritative
//     OI snapshot — zeros inside it are explicit zeros. It is persisted.
//   • A chain that reports NO open interest at all (or synthesizes it from
//     premium) is treated as "OI not refreshed yet", NOT as zero OI. The most
//     recent persisted OI snapshot for the same contracts is carried forward
//     and its age is reported.
//   • Contracts with no valid OI anywhere are returned with `null` OI and are
//     excluded from OI-dependent calculations. Missing != zero.
//
// Market data (price, IV, gamma) is ALWAYS taken from the freshest fetch and
// is never carried forward.

import { createServerFn } from "@tanstack/react-start";
import { fetchOptions } from "@/lib/options.functions";
import { fetchCboeSpxChain } from "@/lib/cboe.functions";

export type IntradayStrike = {
  strike: number;
  /** null = no valid open interest known for this contract (missing, not zero). */
  callOI: number | null;
  putOI: number | null;
  callGamma: number;
  putGamma: number;
  callIV: number;
  putIV: number;
};

export type IntradayChain = {
  inst: "SPY" | "SPX";
  expiration: string;
  expirations: string[];
  spot: number;
  strikes: IntradayStrike[];
  /** Timestamp of the OI values in use (may be an earlier session). */
  oiAsOf: string | null;
  /** True when OI was carried forward from an earlier snapshot. */
  oiCarried: boolean;
  /** Timestamp of the price/IV/gamma data. */
  marketAsOf: string | null;
  contracts: number;
  /** Contracts with no valid OI (excluded from OI-dependent maths). */
  missingOI: number;
  feed: string;
};

type OiSnapshot = { asOf: string; oi: Record<string, [number, number]> };

export const fetchIntradayChain = createServerFn({ method: "GET" })
  .inputValidator((d: { inst: "SPY" | "SPX"; expiration?: string }) => ({
    inst: d.inst === "SPX" ? ("SPX" as const) : ("SPY" as const),
    expiration: d.expiration || undefined,
  }))
  .handler(async ({ data }): Promise<IntradayChain> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const chain =
      data.inst === "SPY"
        ? await fetchOptions({ data: { ticker: "SPY", expiration: data.expiration } })
        : await fetchCboeSpxChain({ data: { expiration: data.expiration } });

    const marketAsOf =
      chain.localFetchTimestamp ?? chain.providerTimestamp ?? chain.cachedAt ?? new Date().toISOString();

    // A premium-synthesized chain is NOT an OI snapshot.
    const synthesized = chain.oiSource === "proxy-premium";
    const hasRealOI =
      !synthesized && chain.strikes.some((s) => (s.callOI ?? 0) > 0 || (s.putOI ?? 0) > 0);

    const key = `OI_SNAP:${data.inst}:${chain.expiration}`;
    let oiAsOf: string | null = null;
    let oiCarried = false;
    let stored: OiSnapshot | null = null;

    if (hasRealOI) {
      oiAsOf = marketAsOf;
      const oi: Record<string, [number, number]> = {};
      for (const s of chain.strikes) oi[String(s.strike)] = [s.callOI ?? 0, s.putOI ?? 0];
      const snap: OiSnapshot = { asOf: marketAsOf, oi };
      try {
        await supabaseAdmin
          .from("options_cache" as any)
          .upsert({ cache_key: key, data: snap, updated_at: marketAsOf });
      } catch {
        /* persistence is best-effort */
      }
    } else {
      try {
        const { data: row } = await supabaseAdmin
          .from("options_cache" as any)
          .select("data, updated_at")
          .eq("cache_key", key)
          .maybeSingle();
        if (row && (row as any).data?.oi) {
          stored = (row as any).data as OiSnapshot;
          oiAsOf = stored.asOf ?? ((row as any).updated_at as string);
          oiCarried = true;
        }
      } catch {
        /* ignore */
      }
    }

    let missingOI = 0;
    const strikes: IntradayStrike[] = chain.strikes.map((s) => {
      let callOI: number | null;
      let putOI: number | null;
      if (hasRealOI) {
        callOI = s.callOI ?? 0;
        putOI = s.putOI ?? 0;
      } else {
        const v = stored?.oi[String(s.strike)];
        callOI = v ? v[0] : null;
        putOI = v ? v[1] : null;
      }
      if (callOI == null && putOI == null) missingOI++;
      return {
        strike: s.strike,
        callOI,
        putOI,
        callGamma: s.callGamma ?? 0,
        putGamma: s.putGamma ?? 0,
        callIV: s.callIV ?? 0,
        putIV: s.putIV ?? 0,
      };
    });

    return {
      inst: data.inst,
      expiration: chain.expiration,
      expirations: (chain.expirations ?? []).map((e) => e.date),
      spot: chain.price,
      strikes,
      oiAsOf,
      oiCarried,
      marketAsOf,
      contracts: strikes.length * 2,
      missingOI: missingOI * 2,
      feed: data.inst === "SPX" ? "CBOE Delayed" : synthesized ? "Yahoo (no OI reported)" : "Yahoo Finance",
    };
  });
