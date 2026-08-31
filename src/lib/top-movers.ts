// SPY TOP MOVERS — which individual stocks are moving SPY the most right now.
//
// Ranking metric is ALWAYS: index weight x stock % move (percentage points of
// S&P 500 move), never the raw % move. Cash stocks only — perps and futures are
// never mixed into this ranking.

import { etClock } from "@/lib/spy-session";

export type MoverQuote = {
  symbol: string;
  price: number | null;
  changePct: number | null;
  prevClose: number | null;
  marketCap: number | null;
  preMarketPrice: number | null;
  preMarketChangePct?: number | null;
  preMarketTs?: number | null;
  postMarketPrice?: number | null;
  postMarketChangePct?: number | null;
  postMarketTs?: number | null;
  ts: number | null;
};

/**
 * Calculation universe: the largest S&P 500 constituents by index weight.
 * These names carry the overwhelming majority of any single-stock impact on
 * SPY. NVDA is always present, but is never force-ranked.
 */
export const MOVER_UNIVERSE = [
  "NVDA", "MSFT", "AAPL", "AMZN", "META", "GOOGL", "GOOG", "AVGO", "TSLA",
  "BRK-B", "JPM", "LLY", "V", "XOM", "UNH", "MA", "COST", "JNJ", "HD", "PG",
  "WMT", "ORCL", "NFLX", "ABBV", "BAC", "CRM", "AMD", "CVX", "KO", "MRK",
  "PEP", "LIN", "TMO", "ADBE", "CSCO",
];

/**
 * Share of total S&P 500 market cap covered by MOVER_UNIVERSE. Used to convert
 * live market caps into index weights so weights are never hard-coded and drift
 * with prices. Calibrated against published index concentration (top ~35 names).
 */
const UNIVERSE_CAP_SHARE = 0.55;

/** GOOG/GOOGL are one company with two share classes — never counted twice. */
const SHARE_CLASS_MERGE: Record<string, string> = { GOOG: "GOOGL" };

export type MoverSessionMode = "REGULAR" | "PREMARKET" | "AFTERHOURS" | "CLOSED";

export type Mover = {
  symbol: string;
  /** Combined index weight, in %. */
  weightPct: number;
  /** % move vs. the previous regular-session close, for the active session. */
  changePct: number;
  /** Estimated contribution to the S&P 500 move, in percentage points. */
  pp: number;
  /** Share of total absolute contribution across the universe, in %. */
  sharePct: number;
  impact: "VERY HIGH" | "HIGH" | "MODERATE";
  /** Share of the current SPY move, in %, only when mathematically meaningful. */
  spyMoveSharePct: number | null;
  price: number | null;
  ts: number | null;
};

export type TopMovers = {
  mode: MoverSessionMode;
  /** Human label for the price basis in use. */
  sessionLabel: string;
  /** True when actual cash-stock prices for this session are available. */
  available: boolean;
  unavailableNote: string | null;
  movers: Mover[];
  topDriver: Mover | null;
  spyChangePct: number | null;
  /** True when opposing contributions cancel out, making share-of-move unstable. */
  offsetting: boolean;
  weightsSource: "live-market-cap" | "unavailable";
  updatedAt: string;
};

/** Which cash-equity session applies right now (America/New_York schedule). */
export function moverSession(now: Date = new Date()): MoverSessionMode {
  const { day, minutes } = etClock(now);
  if (day === 0 || day === 6) return "CLOSED";
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return "REGULAR";
  if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) return "PREMARKET";
  if (minutes >= 16 * 60 && minutes < 20 * 60) return "AFTERHOURS";
  return "CLOSED";
}

const SESSION_LABELS: Record<MoverSessionMode, string> = {
  REGULAR: "Regular session",
  PREMARKET: "Premarket",
  AFTERHOURS: "After hours",
  CLOSED: "Cash stocks closed",
};

/** Session-correct % move vs. the previous regular-session close. */
function sessionMove(q: MoverQuote, mode: MoverSessionMode): { pct: number; ts: number | null; price: number | null } | null {
  const fromPrice = (p: number | null | undefined, ts: number | null | undefined) => {
    if (p == null || q.prevClose == null || q.prevClose <= 0) return null;
    return { pct: ((p - q.prevClose) / q.prevClose) * 100, ts: ts ?? null, price: p };
  };
  if (mode === "REGULAR") {
    if (q.changePct == null) return fromPrice(q.price, q.ts);
    return { pct: q.changePct, ts: q.ts, price: q.price };
  }
  if (mode === "PREMARKET") {
    if (q.preMarketChangePct != null && q.preMarketPrice != null) {
      return { pct: q.preMarketChangePct, ts: q.preMarketTs ?? null, price: q.preMarketPrice };
    }
    return fromPrice(q.preMarketPrice, q.preMarketTs);
  }
  if (mode === "AFTERHOURS") {
    if (q.postMarketChangePct != null && q.postMarketPrice != null) {
      // Post-market % is quoted vs. the regular close; restate vs. prev close.
      const reg = q.changePct ?? 0;
      return { pct: reg + q.postMarketChangePct, ts: q.postMarketTs ?? null, price: q.postMarketPrice };
    }
    if (q.changePct != null) return { pct: q.changePct, ts: q.ts, price: q.price };
    return null;
  }
  return null;
}

/** Session-correct % move vs. previous regular close for a single symbol. */
export function sessionMovePct(q: MoverQuote | undefined, mode: MoverSessionMode): number | null {
  if (!q) return null;
  return sessionMove(q, mode)?.pct ?? null;
}

export function computeTopMovers(input: {
  quotes: Record<string, MoverQuote>;
  spyChangePct: number | null;
  mode?: MoverSessionMode;
  updatedAt: string;
}): TopMovers {
  const mode = input.mode ?? moverSession();
  const { quotes } = input;
  const base: TopMovers = {
    mode,
    sessionLabel: SESSION_LABELS[mode],
    available: false,
    unavailableNote: null,
    movers: [],
    topDriver: null,
    spyChangePct: input.spyChangePct,
    offsetting: false,
    weightsSource: "unavailable",
    updatedAt: input.updatedAt,
  };

  if (mode === "CLOSED") {
    return { ...base, unavailableNote: "Cash Stocks Closed" };
  }

  // --- merged market caps (share classes combined once)
  const caps = new Map<string, number>();
  for (const sym of MOVER_UNIVERSE) {
    const cap = quotes[sym]?.marketCap;
    if (!cap) continue;
    const key = SHARE_CLASS_MERGE[sym] ?? sym;
    caps.set(key, (caps.get(key) ?? 0) + cap);
  }
  const totalCap = [...caps.values()].reduce((a, c) => a + c, 0);
  if (totalCap <= 0) {
    return { ...base, unavailableNote: "Constituent weights unavailable" };
  }
  const indexCap = totalCap / UNIVERSE_CAP_SHARE;

  // --- session-correct move per merged name (cap-weighted across share classes)
  const moves = new Map<string, { num: number; den: number; ts: number | null; price: number | null }>();
  for (const sym of MOVER_UNIVERSE) {
    const q = quotes[sym];
    if (!q?.marketCap) continue;
    const m = sessionMove(q, mode);
    if (!m) continue;
    const key = SHARE_CLASS_MERGE[sym] ?? sym;
    const prev = moves.get(key) ?? { num: 0, den: 0, ts: null, price: null };
    moves.set(key, {
      num: prev.num + m.pct * q.marketCap,
      den: prev.den + q.marketCap,
      ts: Math.max(prev.ts ?? 0, m.ts ?? 0) || null,
      // Show the primary (first listed) class price.
      price: prev.price ?? (SHARE_CLASS_MERGE[sym] ? null : m.price),
    });
  }

  const rows = [...moves.entries()]
    .filter(([, v]) => v.den > 0)
    .map(([symbol, v]) => {
      const weightPct = ((caps.get(symbol) ?? 0) / indexCap) * 100;
      const changePct = v.num / v.den;
      return {
        symbol,
        weightPct,
        changePct,
        pp: (weightPct / 100) * changePct,
        price: v.price,
        ts: v.ts,
      };
    });

  if (rows.length < 3) {
    return {
      ...base,
      unavailableNote:
        mode === "PREMARKET" || mode === "AFTERHOURS"
          ? "No actual extended-hours stock prices available"
          : "Cash stock prices unavailable",
    };
  }

  const totalAbs = rows.reduce((a, r) => a + Math.abs(r.pp), 0);
  const netPp = rows.reduce((a, r) => a + r.pp, 0);
  // Heavily offsetting contributions (or a flat tape) make share-of-move unstable.
  const offsetting =
    input.spyChangePct == null ||
    Math.abs(input.spyChangePct) < 0.15 ||
    (totalAbs > 0 && Math.abs(netPp) / totalAbs < 0.25);

  const ranked = rows.sort((a, b) => Math.abs(b.pp) - Math.abs(a.pp));
  const movers: Mover[] = ranked.map((r) => {
    const sharePct = totalAbs > 0 ? (Math.abs(r.pp) / totalAbs) * 100 : 0;
    return {
      ...r,
      sharePct,
      impact: sharePct >= 25 ? "VERY HIGH" : sharePct >= 12 ? "HIGH" : "MODERATE",
      spyMoveSharePct:
        offsetting || input.spyChangePct == null ? null : (r.pp / input.spyChangePct) * 100,
    };
  });

  return {
    ...base,
    available: true,
    movers,
    topDriver: movers[0] ?? null,
    offsetting,
    weightsSource: "live-market-cap",
  };
}
