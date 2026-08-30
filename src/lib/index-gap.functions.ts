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

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36";

type Series = {
  price: number | null;
  ts: number | null;
  times: number[];
  closes: (number | null)[];
  sessionDay: string | null;
};

async function chart(symbol: string): Promise<Series | null> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        symbol,
      )}?interval=1m&range=1d`,
      { headers: { "User-Agent": UA, Accept: "application/json" } },
    );
    if (!res.ok) { console.warn("[index-gap] " + symbol + " HTTP " + res.status); return null; }
    const json: any = await res.json();
    const r = json?.chart?.result?.[0];
    if (!r) return null;
    const price =
      typeof r.meta?.regularMarketPrice === "number" ? r.meta.regularMarketPrice : null;
    const ts =
      typeof r.meta?.regularMarketTime === "number" ? r.meta.regularMarketTime * 1000 : null;
    const times: number[] = Array.isArray(r.timestamp)
      ? r.timestamp.map((t: number) => t * 1000)
      : [];
    const closes: (number | null)[] = r.indicators?.quote?.[0]?.close ?? [];
    const sessionDay = ts ? dayCT(ts) : null;
    return { price, ts, times, closes, sessionDay };
  } catch (e) {
    console.warn("[index-gap] " + symbol + " error", e);
    return null;
  }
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
    const [spy, xsp, spx] = await Promise.all([
      chart("SPY"),
      chart("^XSP"),
      chart("^GSPC"),
    ]);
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
