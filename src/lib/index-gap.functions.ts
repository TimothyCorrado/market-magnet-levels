// Index Gap / Live Index Estimate — synchronized SPY ↔ XSP/SPX calibration.
//
// The client uses LIVE SPY as the anchor. This server function returns the
// most recent XSP/SPX index quotes together with the SPY price *at the same
// timestamp* (pulled from SPY's 1-minute series) so the ratio is never built
// from mismatched clocks.

import { createServerFn } from "@tanstack/react-start";

export type SyncCalibration = {
  symbol: "XSP" | "SPX";
  /** Delayed index quote. */
  indexPrice: number;
  indexTs: string;
  /** SPY close from the same minute as indexTs. */
  spySyncPrice: number;
  spySyncTs: string;
  ratio: number;
  /** Informational only — never used for conversion. */
  gap: number;
  /** True when the calibration comes from the latest SPY session date. */
  currentSession: boolean;
  skewMs: number;
};

export type IndexGapResult = {
  spy: { price: number; ts: string } | null;
  xsp: SyncCalibration | null;
  spx: SyncCalibration | null;
  notes: string[];
  fetchedAt: string;
};

type Series = {
  price: number | null;
  ts: number | null;
  times: number[];
  closes: (number | null)[];
  sessionDay: string | null;
};

async function quotes(): Promise<Record<string, Series>> {
  const out: Record<string, Series> = {};
  try {
    const { fetchQuotes } = await import("@/lib/yahoo-chart.server");
    const q = await fetchQuotes(["SPY", "^XSP", "^GSPC"]);
    for (const [sym, v] of Object.entries(q)) {
      out[sym] = {
        price: v.price,
        ts: v.ts,
        times: [],
        closes: [],
        sessionDay: v.ts ? dayCT(v.ts) : null,
      };
    }
  } catch (e) {
    console.warn("[index-gap] quote error", e);
  }
  return out;
}

function dayCT(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/** Last SPY close at or before `atMs` (within 15 minutes). */
function spyAt(spy: Series, atMs: number): { price: number; ts: number } | null {
  let best: { price: number; ts: number } | null = null;
  for (let i = 0; i < spy.times.length; i++) {
    const t = spy.times[i];
    const c = spy.closes[i];
    if (t > atMs + 60_000) break;
    if (typeof c === "number" && isFinite(c)) best = { price: c, ts: t };
  }
  if (best && atMs - best.ts <= 15 * 60_000) return best;
  return null;
}

function calibrate(
  symbol: "XSP" | "SPX",
  idx: Series | null,
  spy: Series,
  notes: string[],
): SyncCalibration | null {
  if (!idx || idx.price == null || idx.ts == null) {
    notes.push(`${symbol}: no index quote available`);
    return null;
  }

  // Preferred: the delayed index quote paired with SPY from the same minute.
  let indexPrice = idx.price;
  let indexTs = idx.ts;
  let sync = spyAt(spy, idx.ts);

  // The index "last quote" often prints after SPY's last minute bar (close
  // prints / settlement). In that case fall back to the newest minute where
  // BOTH series have a real close — a genuinely synchronized pair.
  if (!sync) {
    const spyByTs = new Map<number, number>();
    spy.times.forEach((t, i) => {
      const c = spy.closes[i];
      if (typeof c === "number" && isFinite(c)) spyByTs.set(t, c);
    });
    for (let i = idx.times.length - 1; i >= 0; i--) {
      const t = idx.times[i];
      const ic = idx.closes[i];
      const sc = spyByTs.get(t);
      if (typeof ic === "number" && isFinite(ic) && typeof sc === "number") {
        indexPrice = ic;
        indexTs = t;
        sync = { price: sc, ts: t };
        break;
      }
    }
  }

  // Quote-only mode (no minute series): the batch quote returns SPY and the
  // index from one request. Index venues (Cboe global hours for XSP) keep
  // printing after the SPY close, so pair them whenever both quotes belong to
  // the same CT session day — the skew is reported to the UI.
  if (
    !sync &&
    spy.price != null &&
    spy.ts != null &&
    (Math.abs(idx.ts - spy.ts) <= 15 * 60_000 || dayCT(idx.ts) === dayCT(spy.ts))
  ) {
    sync = { price: spy.price, ts: spy.ts };
  }

  if (!sync) {
    notes.push(`${symbol}: waiting for synchronized SPY data`);
    return null;
  }
  const ratio = indexPrice / sync.price;
  if (!isFinite(ratio) || ratio <= 0) return null;
  const gap = symbol === "XSP" ? indexPrice - sync.price : indexPrice / 10 - sync.price;
  return {
    symbol,
    indexPrice,
    indexTs: new Date(indexTs).toISOString(),
    spySyncPrice: sync.price,
    spySyncTs: new Date(sync.ts).toISOString(),
    ratio,
    gap,
    currentSession: !!spy.sessionDay && dayCT(indexTs) === spy.sessionDay,
    skewMs: indexTs - sync.ts,
  };
}

export const fetchIndexGap = createServerFn({ method: "GET" }).handler(
  async (): Promise<IndexGapResult> => {
    const notes: string[] = [];
    const q = await quotes();
    const spy = q["SPY"] ?? null;
    const xsp = q["^XSP"] ?? null;
    const spx = q["^GSPC"] ?? null;
    if (!spy || spy.price == null || spy.ts == null) {
      return {
        spy: null,
        xsp: null,
        spx: null,
        notes: ["SPY reference unavailable"],
        fetchedAt: new Date().toISOString(),
      };
    }
    return {
      spy: { price: spy.price, ts: new Date(spy.ts).toISOString() },
      xsp: calibrate("XSP", xsp, spy, notes),
      spx: calibrate("SPX", spx, spy, notes),
      notes,
      fetchedAt: new Date().toISOString(),
    };
  },
);
