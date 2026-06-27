// Auto-snapshot + day-over-day positioning diff.
//
// `saveChainSnapshot` upserts a single snapshot per (symbol, expiration, day);
// repeated calls during the day overwrite the same row, so the table always
// contains the latest snapshot for that trading day.
//
// `getPositioningDiff` returns the latest snapshots for each tracked expiration
// of a symbol plus the most-recent prior-trading-day snapshot for the same
// expiration, so the client can render per-strike OI / GEX deltas.

import { createServerFn } from "@tanstack/react-start";

export type SnapStrike = {
  k: number; // strike
  co: number; // callOI
  po: number; // putOI
  cv: number; // callVol
  pv: number; // putVol
  cg: number; // callGamma
  pg: number; // putGamma
  ci: number; // callIV
  pi: number; // putIV
  ng: number; // netGEX
};

export type ChainSnapshotRow = {
  id: string;
  symbol: string;
  expiration: string;
  snap_date: string; // YYYY-MM-DD
  captured_at: string;
  spot: number | null;
  strikes: SnapStrike[];
};

export const saveChainSnapshot = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      symbol: string;
      expiration: string;
      spot: number | null;
      strikes: SnapStrike[];
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Trading-day key in US/Eastern (market timezone). Date arithmetic is
    // simple because we only need a date string.
    const now = new Date();
    const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
    const snap_date = et.toISOString().slice(0, 10);

    const payload = {
      symbol: data.symbol.toUpperCase(),
      expiration: data.expiration,
      snap_date,
      captured_at: now.toISOString(),
      spot: data.spot,
      strikes: data.strikes as unknown as object,
    };

    const { error } = await supabaseAdmin
      .from("chain_snapshots" as never)
      .upsert(payload as never, { onConflict: "symbol,expiration,snap_date" });

    if (error) throw new Error(error.message);
    return { ok: true, snap_date };
  });

export const getPositioningDiff = createServerFn({ method: "GET" })
  .inputValidator((d: { symbol: string }) => ({ symbol: d.symbol.toUpperCase() }))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Pull the most recent ~10 snap_dates per symbol — small payload, lets us
    // pair each "today" expiration with the latest prior-day snapshot for the
    // same expiration even if a date is missing.
    const { data: rows, error } = await supabaseAdmin
      .from("chain_snapshots" as never)
      .select("symbol,expiration,snap_date,captured_at,spot,strikes")
      .eq("symbol", data.symbol)
      .order("snap_date", { ascending: false })
      .limit(200);

    if (error) throw new Error(error.message);

    const all = (rows ?? []) as unknown as ChainSnapshotRow[];
    if (all.length === 0) {
      return { today: [], prior: [], hasPrior: false };
    }

    const latestDate = all[0].snap_date;
    const today = all.filter((r) => r.snap_date === latestDate);

    // For each (expiration) in `today`, find the latest prior-day snapshot.
    const prior: ChainSnapshotRow[] = [];
    for (const t of today) {
      const p = all.find(
        (r) => r.expiration === t.expiration && r.snap_date < latestDate,
      );
      if (p) prior.push(p);
    }

    return { today, prior, hasPrior: prior.length > 0 };
  });
