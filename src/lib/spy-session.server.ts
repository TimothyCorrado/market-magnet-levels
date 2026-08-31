// Server-only resolver for the canonical current SPY price.
//
// Priority (never violated):
//   1. Actual fresh SPY quote — regular, extended, or overnight tape
//   2. ES/MES-derived SPY estimate (only when no fresh actual SPY tick exists)
//   3. Hyperliquid S&P perp-derived estimate (supplementary fallback)
//   4. Last regular-session close, explicitly labelled as such

import { fetchSessionQuote } from "@/lib/yahoo-chart.server";
import { fetchHlPerps } from "@/lib/hyperliquid.server";
import { HL_SP500 } from "@/lib/market-internals";
import {
  isFreshFor,
  spyScheduledSession,
  spyOvernightSessionOpen,
  type SpyPrice,
  type SpyTradingSession,
} from "@/lib/spy-session";

const WEBULL_SPY_TICKER = 913243251;
const WEBULL_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json",
  did: "3f7a1c9e5b2d4f8a6c0e1b3d5f7a9c11",
  App: "global",
  app: "global",
  platform: "web",
  os: "web",
  osv: "i9zh",
  hl: "en",
  ver: "3.39.18",
  lzone: "dc_core_r001",
};

const n = (v: unknown): number | null => {
  const x = typeof v === "string" ? parseFloat(v) : v;
  return typeof x === "number" && isFinite(x) ? x : null;
};

type NightQuote = {
  price: number;
  ts: number;
  high: number | null;
  low: number | null;
  prevRef: number | null;
  session: "OVERNIGHT" | "EXTENDED";
};

/**
 * Overnight / extended SPY tape. Yahoo does not publish the 20:00–04:00 ET
 * night session, so we read the broker tape that does. Returns null whenever
 * no night print is currently available (weekend, halted feed, etc.).
 */
async function fetchNightQuote(): Promise<NightQuote | null> {
  try {
    const url = `https://quotes-gw.webullfintech.com/api/stock/tickerRealTime/getQuote?tickerId=${WEBULL_SPY_TICKER}&includeSecu=1&includeQuote=1&more=1`;
    const res = await fetch(url, { headers: WEBULL_HEADERS });
    if (!res.ok) return null;
    const d: any = await res.json();

    const close = n(d.close);
    const overnightActive = n(d.overnight) === 1 || d.overnight === true;
    const nPrice = n(d.nPrice) ?? (overnightActive ? n(d.pPrice) : null);
    const nTs = Date.parse(d.nTradeTime ?? d.tradeTime ?? "");

    if (overnightActive && nPrice && isFinite(nTs)) {
      return {
        price: nPrice,
        ts: nTs,
        high: n(d.nHigh) ?? n(d.pHigh),
        low: n(d.nLow) ?? n(d.pLow),
        prevRef: close,
        session: "OVERNIGHT",
      };
    }

    // Extended-hours print (pre / post) — Webull reports it on the p* fields.
    const pPrice = n(d.pPrice);
    const pTs = Date.parse(d.tradeTime ?? "");
    if (pPrice && isFinite(pTs)) {
      return {
        price: pPrice,
        ts: pTs,
        high: n(d.pHigh),
        low: n(d.pLow),
        prevRef: close,
        session: "EXTENDED",
      };
    }
  } catch {
    /* fall through to other sources */
  }
  return null;
}

export async function resolveSpyPrice(): Promise<SpyPrice> {
  const scheduled = spyScheduledSession();
  const overnightOpen = spyOvernightSessionOpen();
  const notes: string[] = [];

  const [yq, night] = await Promise.all([
    fetchSessionQuote("SPY").catch(() => null),
    fetchNightQuote().catch(() => null),
  ]);

  const regularPrice = yq?.regularPrice ?? null;
  const regularTs = yq?.regularTs ?? null;
  const prevClose = yq?.prevClose ?? null;

  type Cand = {
    price: number;
    ts: number;
    session: SpyTradingSession;
    source: SpyPrice["source"];
    high: number | null;
    low: number | null;
    ref: number | null;
  };
  const cands: Cand[] = [];

  if (regularPrice && regularTs) {
    cands.push({
      price: regularPrice,
      ts: regularTs,
      session: "REGULAR",
      source: "SPY_REGULAR",
      high: yq?.dayHigh ?? null,
      low: yq?.dayLow ?? null,
      ref: prevClose,
    });
  }
  if (yq?.preMarketPrice && yq.preMarketTs) {
    cands.push({
      price: yq.preMarketPrice,
      ts: yq.preMarketTs,
      session: "EXTENDED",
      source: "SPY_EXTENDED",
      high: null,
      low: null,
      ref: regularPrice ?? prevClose,
    });
  }
  if (yq?.postMarketPrice && yq.postMarketTs) {
    cands.push({
      price: yq.postMarketPrice,
      ts: yq.postMarketTs,
      session: "EXTENDED",
      source: "SPY_EXTENDED",
      high: null,
      low: null,
      ref: regularPrice ?? prevClose,
    });
  }
  if (night) {
    cands.push({
      price: night.price,
      ts: night.ts,
      session: night.session,
      source: night.session === "OVERNIGHT" ? "SPY_OVERNIGHT" : "SPY_EXTENDED",
      high: night.high,
      low: night.low,
      ref: night.prevRef ?? regularPrice ?? prevClose,
    });
  }

  // 1. Freshest ACTUAL SPY print wins, whatever session it came from.
  const fresh = cands
    .filter((c) => isFreshFor(c.session, c.ts))
    .sort((a, b) => b.ts - a.ts)[0];

  const overnightPrint = !!fresh && fresh.session === "OVERNIGHT";
  const feed = {
    provider: "Yahoo Finance (regular / pre / post) + Webull tape (overnight ATS)",
    // Webull publishes the 20:00–04:00 ET overnight ATS tape; Yahoo does not.
    overnightSupported: true,
    overnightAvailable: overnightPrint,
    note: overnightPrint
      ? "Overnight SPY prints available from the broker tape."
      : overnightOpen
        ? "SPY overnight session is OPEN, but our current feed is not returning overnight ATS prints. This is a data-feed limitation, not a closed market."
        : "Overnight SPY tape not currently in session.",
  };

  const base = {
    regularPrice,
    regularTs: regularTs ? new Date(regularTs).toISOString() : null,
    previousClose: prevClose,
    scheduledSession: scheduled,
    overnightSessionOpen: overnightOpen,
    feed,
    notes,
    fetchedAt: new Date().toISOString(),
  };

  if (fresh) {
    const ref = fresh.session === "REGULAR" ? (prevClose ?? null) : (fresh.ref ?? null);
    const change = ref != null ? fresh.price - ref : null;
    return {
      ...base,
      price: fresh.price,
      ts: new Date(fresh.ts).toISOString(),
      source: fresh.source,
      live: true,
      isActualSpyPrice: true,
      confidence: "high",
      session: fresh.session,
      sessionChange: change,
      sessionChangePct: change != null && ref ? (change / ref) * 100 : null,
      sessionHigh: fresh.high,
      sessionLow: fresh.low,
    };
  }

  if (overnightOpen) {
    notes.push(
      "SPY overnight session is OPEN — actual overnight SPY quote unavailable from the current feed.",
    );
  } else {
    notes.push("No fresh SPY print available — showing a derived reference.");
  }

  // 2. ES / MES derived estimate: apply the futures' own move since its prior
  // settle to the SPY regular-session reference. The result must genuinely be
  // ES-derived — never the unchanged regular close under an ES label.
  try {
    const es = await fetchSessionQuote("ES=F");
    const esPrice = es?.regularPrice ?? null;
    const esPrev = es?.prevClose ?? null;
    const spyRef = regularPrice ?? prevClose;
    if (esPrice && esPrev && spyRef) {
      const move = esPrice / esPrev;
      if (move > 0.9 && move < 1.1) {
        const est = spyRef * move;
        const change = est - spyRef;
        notes.push(
          `ES/MES ${esPrice.toFixed(2)} vs prior settle ${esPrev.toFixed(2)} (${((move - 1) * 100).toFixed(2)}%) applied to SPY reference ${spyRef.toFixed(2)}.`,
        );
        return {
          ...base,
          price: +est.toFixed(2),
          ts: es?.regularTs ? new Date(es.regularTs).toISOString() : new Date().toISOString(),
          source: "ES_ESTIMATE",
          live: false,
          isActualSpyPrice: false,
          confidence: "medium",
          session: overnightOpen ? "OVERNIGHT" : "CLOSED",
          sessionChange: change,
          sessionChangePct: (change / spyRef) * 100,
          sessionHigh: null,
          sessionLow: null,
        };
      }
    }
    notes.push("ES/MES estimate unavailable (no usable futures move).");
  } catch {
    notes.push("ES/MES estimate unavailable (futures fetch failed).");
  }

  // 3. Hyperliquid S&P perp derived estimate (secondary confirmation).
  try {
    const perps = await fetchHlPerps([HL_SP500]);
    const p = perps[HL_SP500];
    if (p?.mark && regularPrice) {
      const ratio = p.prevDayPx ? regularPrice / p.prevDayPx : null;
      if (ratio && ratio > 0) {
        const est = p.mark * ratio;
        const change = est - regularPrice;
        return {
          ...base,
          price: +est.toFixed(2),
          ts: new Date().toISOString(),
          source: "PERP_ESTIMATE",
          live: false,
          isActualSpyPrice: false,
          confidence: "low",
          session: overnightOpen ? "OVERNIGHT" : "CLOSED",
          sessionChange: change,
          sessionChangePct: (change / regularPrice) * 100,
          sessionHigh: null,
          sessionLow: null,
        };
      }
    }
  } catch {
    /* fall through */
  }

  // 4a. A SPY tape session is scheduled open but nothing could be derived —
  // never present the regular close as a current price.
  if (overnightOpen || scheduled !== "CLOSED") {
    notes.push("SPY estimate unavailable — no actual, futures- or perp-derived price.");
    return {
      ...base,
      price: null,
      ts: null,
      source: "UNAVAILABLE",
      live: false,
      isActualSpyPrice: false,
      confidence: "none",
      session: overnightOpen ? "OVERNIGHT" : scheduled,
      sessionChange: null,
      sessionChangePct: null,
      sessionHigh: null,
      sessionLow: null,
    };
  }

  // 4b. Market fully closed — last regular close, clearly not "live".
  return {
    ...base,
    price: regularPrice,
    ts: base.regularTs,
    source: "SPY_LAST_CLOSE",
    live: false,
    isActualSpyPrice: false,
    confidence: "low",
    session: "CLOSED",
    sessionChange: regularPrice != null && prevClose != null ? regularPrice - prevClose : null,
    sessionChangePct:
      regularPrice != null && prevClose ? ((regularPrice - prevClose) / prevClose) * 100 : null,
    sessionHigh: yq?.dayHigh ?? null,
    sessionLow: yq?.dayLow ?? null,
  };
}

