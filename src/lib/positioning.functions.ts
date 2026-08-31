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

    // Durability: intraday snapshots are upserted on a single row per day, so
    // the latest write would otherwise erase the earlier one. Keep an
    // hour-bucketed copy as well so same-day positioning changes survive
    // refreshes, redeploys and new sessions, and so a prior baseline is never
    // overwritten before the diff is computed.
    if (snap_type === "intraday") {
      const etHour = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "2-digit",
        hour12: false,
      }).format(now);
      const { error: hourErr } = await supabaseAdmin
        .from("chain_snapshots" as never)
        .upsert({ ...payload, snap_type: `intraday_h${etHour}` } as never, {
          onConflict: "symbol,expiration,snap_date,snap_type",
        });
      // Non-fatal: the primary snapshot already persisted.
      if (hourErr) console.warn("[snapshot] hourly bucket failed:", hourErr.message);
    }

    return { ok: true, snap_date, snap_type };
  });


export type ComparisonMode =
  | "exact"
  | "prior-day-cross-exp"
  | "latest-historical"
  | "same-day-intraday"
  | "none";

export type PositioningDiffResult = {
  today: ChainSnapshotRow[];
  prior: ChainSnapshotRow[];
  hasPrior: boolean;
  priorIsDailyClose: boolean;
  latestDate: string | null;
  priorDate: string | null;
  /** ISO timestamp (UTC) of the most recent captured_at across today. */
  latestCapturedAt: string | null;
  /** ISO timestamp (UTC) of the most recent captured_at across the chosen prior rows. */
  priorCapturedAt: string | null;
  comparisonMode: ComparisonMode;
  comparisonLabel: string;
  /** Per-today-expiration diagnostics. */
  matchDetails: Array<{
    expiration: string;
    matchKind: "exact" | "prior-day-cross-exp" | "latest-historical" | "same-day-intraday" | "none";
    priorExpiration: string | null;
    priorDate: string | null;
    priorCapturedAt: string | null;
    priorIsDailyClose: boolean;
  }>;
};

function daysBetween(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!isFinite(ta) || !isFinite(tb)) return Number.POSITIVE_INFINITY;
  return Math.abs(Math.round((ta - tb) / (1000 * 60 * 60 * 24)));
}

export const getPositioningDiff = createServerFn({ method: "GET" })
  .inputValidator((d: { symbol: string }) => ({ symbol: d.symbol.toUpperCase() }))
  .handler(async ({ data }): Promise<PositioningDiffResult> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Phase 1: metadata only. Selecting the heavy `strikes` JSONB for hundreds
    // of rows blows past the Postgres statement timeout, so pick the rows first.
    const { data: rows, error } = await supabaseAdmin
      .from("chain_snapshots" as never)
      .select("id,symbol,expiration,snap_date,snap_type,captured_at")
      .eq("symbol", data.symbol)
      .order("snap_date", { ascending: false })
      .order("captured_at", { ascending: false })
      .limit(400);

    if (error) throw new Error(error.message);

    const empty: PositioningDiffResult = {
      today: [],
      prior: [],
      hasPrior: false,
      priorIsDailyClose: false,
      latestDate: null,
      priorDate: null,
      latestCapturedAt: null,
      priorCapturedAt: null,
      comparisonMode: "none",
      comparisonLabel: "No historical snapshot available",
      matchDetails: [],
    };

    const all = (rows ?? []) as unknown as ChainSnapshotRow[];
    if (all.length === 0) return empty;

    const latestDate = all[0].snap_date;

    // "today" = latest snapshot per (expiration) on the latest snap_date.
    const today: ChainSnapshotRow[] = [];
    const seenExp = new Set<string>();
    for (const r of all) {
      if (r.snap_date !== latestDate) continue;
      if (seenExp.has(r.expiration)) continue;
      today.push(r);
      seenExp.add(r.expiration);
    }

    // All strictly-earlier snapshots for cross-expiration fallback.
    const earlierAll = all.filter((r) => r.snap_date < latestDate);
    // Pre-compute best cross-exp fallback (prefer daily_close on the newest
    // earlier date, else most recent earlier snapshot).
    let crossExpPick: ChainSnapshotRow | null = null;
    if (earlierAll.length > 0) {
      const newestEarlierDate = earlierAll[0].snap_date;
      const sameDate = earlierAll.filter((r) => r.snap_date === newestEarlierDate);
      const closes = sameDate.filter((r) => r.snap_type === "daily_close");
      crossExpPick = closes[0] ?? sameDate[0] ?? earlierAll[0];
    }

    const prior: ChainSnapshotRow[] = [];
    const matchDetails: PositioningDiffResult["matchDetails"] = [];
    let anyExact = false;
    let anyCrossExp = false;
    let anySameDay = false;
    let priorIsDailyCloseAgg = true;
    let priorDateAgg: string | null = null;

    for (const t of today) {
      // Tier 1: exact expiration on a strictly earlier day.
      const sameExpEarlier = earlierAll.filter((r) => r.expiration === t.expiration);
      if (sameExpEarlier.length > 0) {
        const closes = sameExpEarlier.filter((r) => r.snap_type === "daily_close");
        const pick = closes[0] ?? sameExpEarlier[0];
        prior.push(pick);
        if (pick.snap_type !== "daily_close") priorIsDailyCloseAgg = false;
        if (!priorDateAgg || pick.snap_date > priorDateAgg) priorDateAgg = pick.snap_date;
        anyExact = true;
        matchDetails.push({
          expiration: t.expiration,
          matchKind: "exact",
          priorExpiration: pick.expiration,
          priorDate: pick.snap_date,
          priorCapturedAt: pick.captured_at ?? null,
          priorIsDailyClose: pick.snap_type === "daily_close",
        });
        continue;
      }

      // Tier 2/3: cross-expiration fallback. Relabel the prior row's
      // expiration to the today expiration so pairing by (symbol|expiration)
      // still works downstream; strikes match by strike price.
      if (crossExpPick) {
        const relabelled: ChainSnapshotRow = { ...crossExpPick, expiration: t.expiration };
        prior.push(relabelled);
        if (crossExpPick.snap_type !== "daily_close") priorIsDailyCloseAgg = false;
        if (!priorDateAgg || crossExpPick.snap_date > priorDateAgg) {
          priorDateAgg = crossExpPick.snap_date;
        }
        anyCrossExp = true;
        matchDetails.push({
          expiration: t.expiration,
          matchKind: "prior-day-cross-exp",
          priorExpiration: crossExpPick.expiration,
          priorDate: crossExpPick.snap_date,
          priorCapturedAt: crossExpPick.captured_at ?? null,
          priorIsDailyClose: crossExpPick.snap_type === "daily_close",
        });
        continue;
      }

      // Tier 4: no earlier trading day stored yet — fall back to an earlier
      // hour-bucketed snapshot from today so positioning change is still
      // measurable on the very first session.
      const sameDayEarlier = all
        .filter(
          (r) =>
            r.snap_date === latestDate &&
            r.expiration === t.expiration &&
            String(r.snap_type).startsWith("intraday_h") &&
            r.captured_at &&
            t.captured_at &&
            new Date(t.captured_at).getTime() - new Date(r.captured_at).getTime() >
              20 * 60 * 1000,
        )
        .sort((a, b) => (a.captured_at < b.captured_at ? 1 : -1));
      if (sameDayEarlier.length > 0) {
        const pick = sameDayEarlier[0];
        prior.push(pick);
        priorIsDailyCloseAgg = false;
        if (!priorDateAgg || pick.snap_date > priorDateAgg) priorDateAgg = pick.snap_date;
        anySameDay = true;
        matchDetails.push({
          expiration: t.expiration,
          matchKind: "same-day-intraday",
          priorExpiration: pick.expiration,
          priorDate: pick.snap_date,
          priorCapturedAt: pick.captured_at ?? null,
          priorIsDailyClose: false,
        });
        continue;
      }

      matchDetails.push({
        expiration: t.expiration,
        matchKind: "none",
        priorExpiration: null,
        priorDate: null,
        priorCapturedAt: null,
        priorIsDailyClose: false,
      });
    }

    // Determine overall comparison mode and label.
    let comparisonMode: ComparisonMode = "none";
    let comparisonLabel = "No historical snapshot available";
    if (anyExact) {
      comparisonMode = "exact";
      comparisonLabel = "Previous Snapshot (Same Expiration)";
    } else if (anyCrossExp && priorDateAgg && latestDate) {
      const gap = daysBetween(latestDate, priorDateAgg);
      if (gap <= 5) {
        comparisonMode = "prior-day-cross-exp";
        comparisonLabel = "Previous Completed Trading Day";
      } else {
        comparisonMode = "latest-historical";
        comparisonLabel = "Latest Historical Snapshot";
      }
    } else if (anySameDay) {
      comparisonMode = "same-day-intraday";
      comparisonLabel = "Earlier Snapshot Today (intraday)";
    }

    const maxTs = (rows: ChainSnapshotRow[]): string | null => {
      let best: string | null = null;
      for (const r of rows) {
        const ts = r.captured_at ?? null;
        if (ts && (!best || ts > best)) best = ts;
      }
      return best;
    };

    // Phase 2: fetch the heavy payload only for the rows actually used.
    const neededIds = Array.from(new Set([...today, ...prior].map((r) => r.id).filter(Boolean)));
    const payloadById = new Map<string, { spot: number | null; strikes: SnapStrike[] }>();
    if (neededIds.length > 0) {
      const { data: full, error: fullErr } = await supabaseAdmin
        .from("chain_snapshots" as never)
        .select("id,spot,strikes")
        .in("id", neededIds);
      if (fullErr) throw new Error(fullErr.message);
      for (const r of (full ?? []) as unknown as Array<{
        id: string;
        spot: number | null;
        strikes: SnapStrike[];
      }>) {
        payloadById.set(r.id, { spot: r.spot ?? null, strikes: (r.strikes ?? []) as SnapStrike[] });
      }
    }
    const hydrate = (r: ChainSnapshotRow): ChainSnapshotRow => {
      const p = payloadById.get(r.id);
      return { ...r, spot: p?.spot ?? null, strikes: p?.strikes ?? [] };
    };

    return {
      today: today.map(hydrate),
      prior: prior.map(hydrate),
      hasPrior: prior.length > 0,
      priorIsDailyClose: prior.length > 0 ? priorIsDailyCloseAgg : false,
      latestDate,
      priorDate: priorDateAgg,
      latestCapturedAt: maxTs(today),
      priorCapturedAt: maxTs(prior),
      comparisonMode,
      comparisonLabel,
      matchDetails,
    };
  });
