// Auto-snapshot + day-over-day positioning diff.
//
// Snapshots have two `snap_type`s:
//   - 'intraday'     — saved during normal app usage (monitoring)
//   - 'daily_close'  — one official snapshot per completed trading day, used
//                      as the baseline for institutional positioning changes.
//
// `getPositioningDiff` returns:
//   - today: the most recent snapshot per (symbol, expiration), regardless of
//     snap_type. Treated as "latest snapshot".
//   - prior: the most recent snapshot from a STRICTLY EARLIER trading day,
//     preferring 'daily_close'. If today's latest is itself a daily_close,
//     the prior comparison still comes from a strictly earlier trading day.
//   - priorIsDailyClose: whether the prior baseline is an official daily close.

import { createServerFn } from "@tanstack/react-start";

export type SnapType = "intraday" | "daily_close";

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
  snap_type: SnapType;
  captured_at: string;
  spot: number | null;
  strikes: SnapStrike[];
};

function easternDateString(d: Date): string {
  const et = new Date(d.toLocaleString("en-US", { timeZone: "America/New_York" }));
  return et.toISOString().slice(0, 10);
}

export const saveChainSnapshot = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      symbol: string;
      expiration: string;
      spot: number | null;
      strikes: SnapStrike[];
      snap_type?: SnapType;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const now = new Date();
    const snap_date = easternDateString(now);
    const snap_type: SnapType = data.snap_type ?? "intraday";

    const payload = {
      symbol: data.symbol.toUpperCase(),
      expiration: data.expiration,
      snap_date,
      snap_type,
      captured_at: now.toISOString(),
      spot: data.spot,
      strikes: data.strikes as unknown as object,
    };

    const { error } = await supabaseAdmin
      .from("chain_snapshots" as never)
      .upsert(payload as never, {
        onConflict: "symbol,expiration,snap_date,snap_type",
      });

    if (error) throw new Error(error.message);
    return { ok: true, snap_date, snap_type };
  });

export const getPositioningDiff = createServerFn({ method: "GET" })
  .inputValidator((d: { symbol: string }) => ({ symbol: d.symbol.toUpperCase() }))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Pull up to ~30 trading days of snapshots. We need to scan a bit further
    // because each (symbol, expiration) may have both intraday + daily_close.
    const { data: rows, error } = await supabaseAdmin
      .from("chain_snapshots" as never)
      .select("symbol,expiration,snap_date,snap_type,captured_at,spot,strikes")
      .eq("symbol", data.symbol)
      .order("snap_date", { ascending: false })
      .order("captured_at", { ascending: false })
      .limit(600);

    if (error) throw new Error(error.message);

    const all = (rows ?? []) as unknown as ChainSnapshotRow[];
    if (all.length === 0) {
      return {
        today: [] as ChainSnapshotRow[],
        prior: [] as ChainSnapshotRow[],
        hasPrior: false,
        priorIsDailyClose: false,
        latestDate: null as string | null,
        priorDate: null as string | null,
      };
    }

    const latestDate = all[0].snap_date;

    // "today" = latest snapshot per (expiration), regardless of type, on the
    // latest available snap_date.
    const today: ChainSnapshotRow[] = [];
    const seenExp = new Set<string>();
    for (const r of all) {
      if (r.snap_date !== latestDate) continue;
      if (seenExp.has(r.expiration)) continue;
      today.push(r);
      seenExp.add(r.expiration);
    }

    // For each "today" expiration, find a prior snapshot from a STRICTLY
    // earlier trading day. Prefer daily_close, fall back to most recent of
    // any type on that earlier day.
    let priorIsDailyClose = true;
    let priorDate: string | null = null;
    const prior: ChainSnapshotRow[] = [];
    for (const t of today) {
      const earlier = all.filter(
        (r) => r.expiration === t.expiration && r.snap_date < latestDate,
      );
      if (earlier.length === 0) continue;
      const closes = earlier.filter((r) => r.snap_type === "daily_close");
      const pick = closes[0] ?? earlier[0];
      if (pick.snap_type !== "daily_close") priorIsDailyClose = false;
      prior.push(pick);
      if (!priorDate || pick.snap_date > priorDate) priorDate = pick.snap_date;
    }

    return {
      today,
      prior,
      hasPrior: prior.length > 0,
      priorIsDailyClose: prior.length > 0 ? priorIsDailyClose : false,
      latestDate,
      priorDate,
    };
  });
