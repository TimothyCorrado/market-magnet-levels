// SPY Market Internals engine (pure, client-safe).
//
// Three deliberately separate concepts:
//   DIRECT CONTRIBUTION — constituent weight x stock move (mega-caps only)
//   BREADTH             — how many names / sectors participate
//   QQQ CONFIRMATION    — independent confirmation, never a constituent
//   LEVEL WATCH         — reaction to objective time-based highs/lows only
// TREND QUALITY combines them into "how well supported is the CURRENT move",
// which is explicitly NOT a directional prediction.

import { evaluateLevels, type DailyBar, type LevelSignal } from "@/lib/level-watch";
import { getSessionState, type SessionState } from "@/lib/market-session";

export type { DailyBar, LevelSignal };


export type Quote = {
  symbol: string;
  price: number | null;
  changePct: number | null;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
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

export type BarFeatures = {
  /** Recent 5-minute bars, oldest → newest (max 12). */
  recent: { t: number; o: number; h: number; l: number; c: number; v: number }[];
};


/** Hyperliquid HIP-3 perp asset context (24/7 extended-hours proxy). */
export type PerpCtx = {
  name: string;
  mark: number | null;
  oracle: number | null;
  prevDayPx: number | null;
  changePct: number | null;
  /** Mark vs oracle, in %. Positive = perps bid above the spot reference. */
  premiumPct: number | null;
  fundingHourly: number | null;
  fundingAnnualPct: number | null;
  openInterest: number | null;
  dayNotionalVolume: number | null;
};

export const HL_SP500 = "xyz:SP500";
export const HL_NVDA = "xyz:NVDA";

export const MEGACAPS = [
  "NVDA", "MSFT", "AAPL", "AMZN", "META", "GOOGL", "GOOG", "AVGO",
  "TSLA", "BRK-B", "JPM", "LLY", "V", "XOM", "UNH",
];


export const SECTORS: { symbol: string; name: string; spWeight: number }[] = [
  { symbol: "XLK", name: "Technology", spWeight: 0.34 },
  { symbol: "XLF", name: "Financials", spWeight: 0.13 },
  { symbol: "XLY", name: "Cons. Discretionary", spWeight: 0.105 },
  { symbol: "XLC", name: "Communication Svcs", spWeight: 0.1 },
  { symbol: "XLV", name: "Health Care", spWeight: 0.09 },
  { symbol: "XLI", name: "Industrials", spWeight: 0.08 },
  { symbol: "XLP", name: "Cons. Staples", spWeight: 0.05 },
  { symbol: "XLE", name: "Energy", spWeight: 0.03 },
  { symbol: "XLU", name: "Utilities", spWeight: 0.025 },
  { symbol: "XLRE", name: "Real Estate", spWeight: 0.02 },
  { symbol: "XLB", name: "Materials", spWeight: 0.018 },
];

// Share of total S&P 500 market cap represented by the tracked mega-cap list.
// Used to convert live market caps into index weights without hard-coding the
// weights themselves (they drift with every price move).
const TRACKED_CAP_SHARE = 0.42;

/** Fallback weights (%) used only when live market caps are unavailable. */
const FALLBACK_WEIGHTS: Record<string, number> = {
  NVDA: 7.5, MSFT: 6.5, AAPL: 6.0, AMZN: 4.0, META: 2.7, GOOGL: 2.4, GOOG: 2.0,
  AVGO: 2.4, TSLA: 1.9, "BRK-B": 1.6, JPM: 1.5, LLY: 1.3, V: 1.0, XOM: 1.0, UNH: 0.6,
};

export function estimateWeights(quotes: Record<string, Quote>): {
  weights: Record<string, number>;
  source: "live-market-cap" | "fallback";
} {
  const caps = MEGACAPS.map((s) => quotes[s]?.marketCap ?? null);
  const total = caps.reduce<number>((a, c) => a + (c ?? 0), 0);
  const known = caps.filter((c) => c != null).length;
  if (total > 0 && known >= MEGACAPS.length - 3) {
    const indexCap = total / TRACKED_CAP_SHARE;
    const weights: Record<string, number> = {};
    MEGACAPS.forEach((s) => {
      const cap = quotes[s]?.marketCap;
      if (cap) weights[s] = (cap / indexCap) * 100;
    });
    return { weights, source: "live-market-cap" };
  }
  return { weights: { ...FALLBACK_WEIGHTS }, source: "fallback" };
}

// ---------------------------------------------------------------- bar features

/** Keeps only the recent 5-minute bars used to confirm reactions at time-based levels. */
export function extractBarFeatures(bars: {
  t: number[];
  o: (number | null)[];
  h: (number | null)[];
  l: (number | null)[];
  c: (number | null)[];
  v: (number | null)[];
}): BarFeatures | null {
  const rows: { t: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (let i = 0; i < bars.t.length; i++) {
    const o = bars.o[i], h = bars.h[i], l = bars.l[i], c = bars.c[i];
    if (o == null || h == null || l == null || c == null) continue;
    rows.push({ t: bars.t[i], o, h, l, c, v: bars.v[i] ?? 0 });
  }
  if (rows.length < 3) return null;
  return { recent: rows.slice(-12) };
}

/** Converts raw daily bars into the shape the level engine expects. */
export function extractDailyBars(bars: {
  t: number[];
  h: (number | null)[];
  l: (number | null)[];
  c: (number | null)[];
}): DailyBar[] {
  const out: DailyBar[] = [];
  for (let i = 0; i < bars.t.length; i++) {
    const h = bars.h[i], l = bars.l[i], c = bars.c[i];
    if (h == null || l == null || c == null) continue;
    out.push({ t: bars.t[i], h, l, c });
  }
  return out;
}


// ------------------------------------------------------------------- analysis

export type Contribution = { symbol: string; changePct: number; weightPct: number; pp: number };

export type SectorRead = {
  symbol: string;
  name: string;
  price: number | null;
  changePct: number | null;
  spWeight: number;
  /** Share (%) of the tracked sector move that this sector accounts for. */
  driverSharePct: number;
};

export type Internals = {
  spy: { price: number | null; changePct: number | null };
  qqq: {
    price: number | null;
    changePct: number | null;
    verdict: "CONFIRMS" | "DIVERGENCE" | "FLAT";
    relPct: number | null;
  };
  contributors: Contribution[];
  detractors: Contribution[];
  megaAligned: { aligned: number; total: number };
  breadth: { up: number; down: number; flat: number; strongest: SectorRead | null; weakest: SectorRead | null };
  concentration: { symbol: string | null; sharePct: number; level: "LOW" | "MODERATE" | "HIGH"; note: string | null };
  leadership: "BROAD" | "MODERATELY BROAD" | "MIXED" | "CONCENTRATED" | "HIGHLY CONCENTRATED";
  leadershipLabel: string;
  trendQuality: { score: number; label: string; parts: { label: string; value: string; points: number }[] };
  perp: PerpRead;
  nvda: NvdaFocus;
  sectors: SectorRead[];
  /** Sector ETFs + NVDA evaluated against objective time-based highs/lows. */
  levelWatch: LevelSignal[];
  /** Cash-session awareness: what is live right now vs. last cash session. */
  session: SessionState;
  cashLive: boolean;
  /** True when sector/NVDA cash reversal detection is paused (cash market closed). */
  levelWatchPaused: boolean;
  statusLine: string;
  weightsSource: "live-market-cap" | "fallback";
  partial: string[];
  updatedAt: string;
};


const FLAT = 0.05; // |%| below this counts as flat

export function analyzeInternals(input: {
  quotes: Record<string, Quote>;
  features: Record<string, BarFeatures | null>;
  perps?: Record<string, PerpCtx>;
  /** ~6 months of daily bars per symbol for the time-based level engine. */
  daily?: Record<string, DailyBar[]>;
  /** Cash/futures session state; defaults to "now" in America/Chicago. */
  session?: SessionState;
  updatedAt: string;
}): Internals {
  const { quotes, features } = input;
  const session = input.session ?? getSessionState();
  const cashLive = session.cashLive;
  const partial: string[] = [];
  const spyQ = quotes["SPY"];
  const qqqQ = quotes["QQQ"];
  const spyChg = spyQ?.changePct ?? null;
  const dir = spyChg == null ? 0 : spyChg > FLAT ? 1 : spyChg < -FLAT ? -1 : 0;

  // ---- direct contribution (mega-caps only, never QQQ or sector ETFs)
  const { weights, source } = estimateWeights(quotes);
  const contribs: Contribution[] = [];
  for (const sym of MEGACAPS) {
    const q = quotes[sym];
    const w = weights[sym];
    if (!q || q.changePct == null || !w) {
      if (!q) partial.push(sym);
      continue;
    }
    contribs.push({ symbol: sym, changePct: q.changePct, weightPct: w, pp: (w / 100) * q.changePct });
  }
  const sorted = [...contribs].sort((a, b) => b.pp - a.pp);
  const contributors = sorted.filter((c) => c.pp > 0).slice(0, 3);
  const detractors = sorted.filter((c) => c.pp < 0).slice(-3).reverse();

  const alignedCount = contribs.filter((c) =>
    dir === 0 ? Math.abs(c.changePct) > FLAT : dir > 0 ? c.changePct > FLAT : c.changePct < -FLAT,
  ).length;
  const megaAligned = { aligned: alignedCount, total: contribs.length };

  // ---- sector breadth
  const sectors: SectorRead[] = SECTORS.map((s) => ({
    symbol: s.symbol,
    name: s.name,
    price: quotes[s.symbol]?.price ?? null,
    changePct: quotes[s.symbol]?.changePct ?? null,
    spWeight: s.spWeight,
    driverSharePct: 0,
  }));
  const graded = sectors.filter((s) => s.changePct != null);
  const up = graded.filter((s) => (s.changePct as number) > FLAT).length;
  const down = graded.filter((s) => (s.changePct as number) < -FLAT).length;
  const flat = graded.length - up - down;
  const byMove = [...graded].sort((a, b) => (b.changePct as number) - (a.changePct as number));
  SECTORS.forEach((s) => {
    if (!quotes[s.symbol]) partial.push(s.symbol);
  });

  const totalSectorMove = graded.reduce((a, s) => a + Math.abs((s.changePct as number) * s.spWeight), 0);
  for (const s of sectors) {
    if (s.changePct == null || totalSectorMove <= 0) continue;
    s.driverSharePct = (Math.abs(s.changePct * s.spWeight) / totalSectorMove) * 100;
  }

  // ---- time-based level watch (sectors + NVDA as a priority driver)
  const daily = input.daily ?? {};
  const nvdaShare = (() => {
    const c = contribs.find((x) => x.symbol === "NVDA");
    const totalAbs = contribs.reduce((a, x) => a + Math.abs(x.pp), 0);
    return c && totalAbs > 0 ? (Math.abs(c.pp) / totalAbs) * 100 : 0;
  })();

  const levelWatch: LevelSignal[] = [
    ...sectors.map((s) =>
      evaluateLevels({
        symbol: s.symbol,
        name: s.name,
        spWeight: s.spWeight,
        driverSharePct: s.driverSharePct,
        quote: quotes[s.symbol],
        daily: daily[s.symbol] ?? null,
        intraday: features[s.symbol]?.recent ?? null,
      }),
    ),
    evaluateLevels({
      symbol: "NVDA",
      name: "NVIDIA",
      spWeight: (weights["NVDA"] ?? 0) / 100,
      driverSharePct: nvdaShare,
      isDriver: nvdaShare >= 20,
      quote: quotes["NVDA"],
      daily: daily["NVDA"] ?? null,
      intraday: features["NVDA"]?.recent ?? null,
    }),
  ];
  const nvdaSignal = levelWatch[levelWatch.length - 1];


  // ---- QQQ confirmation (independent; not a constituent)
  const qqqChg = qqqQ?.changePct ?? null;
  const relPct = qqqChg != null && spyChg != null ? qqqChg - spyChg : null;
  const qqqVerdict: Internals["qqq"]["verdict"] =
    qqqChg == null || spyChg == null
      ? "FLAT"
      : Math.abs(qqqChg) <= FLAT
        ? "FLAT"
        : Math.sign(qqqChg) === Math.sign(spyChg) && dir !== 0
          ? "CONFIRMS"
          : "DIVERGENCE";

  // ---- leadership concentration
  const sideTotal = contribs
    .filter((c) => (dir >= 0 ? c.pp > 0 : c.pp < 0))
    .reduce((a, c) => a + Math.abs(c.pp), 0);
  const topDriver = [...contribs].sort((a, b) => Math.abs(b.pp) - Math.abs(a.pp))[0] ?? null;
  const topShare =
    topDriver && sideTotal > 0 && (dir >= 0 ? topDriver.pp > 0 : topDriver.pp < 0)
      ? (Math.abs(topDriver.pp) / sideTotal) * 100
      : 0;
  const concLevel: "LOW" | "MODERATE" | "HIGH" = topShare >= 55 ? "HIGH" : topShare >= 35 ? "MODERATE" : "LOW";
  const concentration = {
    symbol: topDriver?.symbol ?? null,
    sharePct: topShare,
    level: concLevel,
    note: concLevel === "HIGH" && topDriver ? `Movement heavily dependent on ${topDriver.symbol}` : null,
  };

  const alignShare = megaAligned.total ? megaAligned.aligned / megaAligned.total : 0;
  const sectorShare = graded.length ? (dir >= 0 ? up : down) / graded.length : 0;
  const breadthScore = (alignShare + sectorShare) / 2;
  const leadership: Internals["leadership"] =
    concLevel === "HIGH" && breadthScore < 0.45
      ? "HIGHLY CONCENTRATED"
      : breadthScore >= 0.75
        ? "BROAD"
        : breadthScore >= 0.6
          ? "MODERATELY BROAD"
          : breadthScore >= 0.45
            ? "MIXED"
            : "CONCENTRATED";

  const dirWord = dir > 0 ? "Bullish" : dir < 0 ? "Bearish" : "Flat";
  const techLed = concentration.symbol && ["NVDA", "MSFT", "AVGO", "AAPL", "META"].includes(concentration.symbol);
  const leadershipLabel =
    dir === 0
      ? "Flat — no clear leadership"
      : leadership === "BROAD" || leadership === "MODERATELY BROAD"
        ? `${dirWord} — Broad Participation`
        : leadership === "MIXED"
          ? `${dirWord} — Mixed Participation`
          : `${dirWord} — Concentrated ${techLed ? "Tech " : ""}Leadership`;

  // ---- reversal pressure: confirmed counter-trend reactions at tracked levels
  // Cash market closed → never generate new reversal pressure from stale quotes.
  const counter = cashLive
    ? levelWatch.filter((s) => s.tone !== "NEUTRAL" && (dir >= 0 ? s.tone === "RED" : s.tone === "GREEN"))
    : [];
  const counterWeight = counter.reduce((a, s) => Math.max(a, s.driverSharePct + (s.isDriver ? 25 : 0)), 0);
  const reversalRiskLabel = !cashLive
    ? "Paused"
    : counter.length && counterWeight >= 20
      ? "Elevated"
      : counter.length
        ? "Moderate"
        : "Low";


  // ---- trend quality (participation & confirmation behind the CURRENT move)
  const parts = [
    { label: "Mega-cap alignment", value: `${megaAligned.aligned}/${megaAligned.total}`, points: Math.round(alignShare * 30) },
    { label: "Sector breadth", value: `${up}/${graded.length} ↑`, points: Math.round(sectorShare * 30) },
    {
      label: "QQQ confirmation",
      value: qqqVerdict === "CONFIRMS" ? "Confirms" : qqqVerdict === "DIVERGENCE" ? "Divergence" : "Flat",
      points: qqqVerdict === "CONFIRMS" ? 15 : qqqVerdict === "FLAT" ? 7 : 0,
    },
    {
      label: "Concentration",
      value: concLevel,
      points: concLevel === "LOW" ? 15 : concLevel === "MODERATE" ? 8 : 0,
    },
    {
      label: "Sector reversal risk",
      value: reversalRiskLabel,
      points: reversalRiskLabel === "Low" || reversalRiskLabel === "Paused" ? 10 : reversalRiskLabel === "Moderate" ? 5 : 0,
    },
  ];
  const score = dir === 0 ? Math.round(parts.reduce((a, p) => a + p.points, 0) * 0.6) : parts.reduce((a, p) => a + p.points, 0);
  const qualityLabel = score >= 75 ? "STRONG" : score >= 55 ? "SOLID" : score >= 40 ? "MIXED" : "FRAGILE";

  // ---- top alerts: confirmed reactions first, then genuine proximity
  const alerts = levelWatch
    .filter((s) => s.level != null)
    .sort((a, b) => (b.tone !== "NEUTRAL" ? 1 : 0) - (a.tone !== "NEUTRAL" ? 1 : 0) || b.score - a.score);

  const statusLine = buildStatusLine({
    dir,
    leadership,
    leadershipLabel,
    qqqVerdict,
    reversalRiskLabel,
    alerts,
    concentration,
    cashLive,
  });

  return {
    spy: { price: spyQ?.price ?? null, changePct: spyChg },
    qqq: { price: qqqQ?.price ?? null, changePct: qqqChg, verdict: qqqVerdict, relPct },
    contributors,
    detractors,
    megaAligned,
    breadth: { up, down, flat, strongest: byMove[0] ?? null, weakest: byMove[byMove.length - 1] ?? null },
    concentration,
    leadership,
    leadershipLabel,
    trendQuality: { score, label: qualityLabel, parts },
    perp: analyzePerp(
      input.perps?.[HL_SP500],
      { changePct: spyChg, prevClose: spyQ?.prevClose ?? null },
      "S&P 500",
      cashLive,
    ),
    nvda: nvdaFocus({
      quotes,
      weights,
      contribs,
      spyChangePct: spyChg,
      levelNote: cashLive && nvdaSignal?.level ? nvdaSignal.headline : null,
      perp: input.perps?.[HL_NVDA],
      cashLive,
    }),
    sectors,
    levelWatch: alerts,
    session,
    cashLive,
    levelWatchPaused: !cashLive,
    statusLine,
    weightsSource: source,
    partial: Array.from(new Set(partial)),
    updatedAt: input.updatedAt,
  };
}


function buildStatusLine(a: {
  dir: number;
  leadership: Internals["leadership"];
  leadershipLabel: string;
  qqqVerdict: Internals["qqq"]["verdict"];
  reversalRiskLabel: string;
  alerts: LevelSignal[];
  concentration: Internals["concentration"];
  cashLive: boolean;
}): string {
  if (!a.cashLive) {
    return a.dir === 0
      ? "Last cash session closed mixed — cash internals are not live."
      : `Last cash session finished ${a.dir > 0 ? "higher" : "lower"} — ${a.leadershipLabel.toLowerCase()}. Cash internals are not live.`;
  }
  const flagged = a.alerts.find((s) => s.tone !== "NEUTRAL");
  if (flagged) {
    return `${flagged.symbol}: ${flagged.headline}.`;
  }

  if (a.dir === 0) return "Mixed / low conviction — no dominant participation.";
  const broad = a.leadership === "BROAD" || a.leadership === "MODERATELY BROAD";
  if (broad && a.qqqVerdict !== "DIVERGENCE") {
    return `${a.dir > 0 ? "Broad bullish" : "Broad bearish"} participation across sectors and mega-caps.`;
  }
  if (a.concentration.level === "HIGH" && a.concentration.symbol) {
    return `${a.dir > 0 ? "Bullish" : "Bearish"} but concentrated — ${a.concentration.symbol} is carrying the move.`;
  }
  if (a.qqqVerdict === "DIVERGENCE") return "Move is not confirmed by QQQ — low conviction.";
  return `${a.dir > 0 ? "Bullish" : "Bearish"} with mixed participation.`;
}

// Sector level analysis lives entirely in src/lib/level-watch.ts (time-based
// highs/lows only). No indicator-derived levels exist in this module.


// ------------------------------------------------- leadership trend (client)

export type LeadershipTrend = {
  state: "STRENGTHENING" | "WEAKENING" | "STABLE";
  note: string;
};

/** Compares the newest reading against one taken ~15+ minutes earlier. */
export function leadershipTrend(
  history: { t: number; breadthUp: number; megaAligned: number; quality: number }[],
): LeadershipTrend {
  if (history.length < 2) return { state: "STABLE", note: "Building session history…" };
  const now = history[history.length - 1];
  const past = history.find((h) => now.t - h.t >= 10 * 60_000) ?? history[0];
  const dBreadth = now.breadthUp - past.breadthUp;
  const dMega = now.megaAligned - past.megaAligned;
  const dQuality = now.quality - past.quality;
  if (dQuality <= -10 || (dBreadth <= -2 && dMega <= -1)) {
    return {
      state: "WEAKENING",
      note: `Participation is deteriorating (breadth ${past.breadthUp}→${now.breadthUp}, mega-caps ${past.megaAligned}→${now.megaAligned}).`,
    };
  }
  if (dQuality >= 10 || (dBreadth >= 2 && dMega >= 1)) {
    return {
      state: "STRENGTHENING",
      note: `Participation is improving (breadth ${past.breadthUp}→${now.breadthUp}, mega-caps ${past.megaAligned}→${now.megaAligned}).`,
    };
  }
  return { state: "STABLE", note: "Participation steady over the last ~15 minutes." };
}

// ------------------------------------------- Hyperliquid perps (24/7 proxy)

export type PerpRead = {
  ctx: PerpCtx | null;
  /** Perp % change vs its previous day mark. */
  changePct: number | null;
  /** Where that move would put the cash proxy (SPY / NVDA) if it carried over. */
  impliedPrice: number | null;
  impliedGap: number | null;
  /** Agreement between the 24/7 perp tape and the cash session. */
  verdict: "CONFIRMS" | "DIVERGENCE" | "FLAT" | "NO DATA";
  /** Positioning read from funding + mark-vs-oracle premium. */
  positioning: "LONGS PAYING" | "SHORTS PAYING" | "BALANCED" | "—";
  note: string;
};

export function analyzePerp(
  ctx: PerpCtx | null | undefined,
  cash: { changePct: number | null; prevClose: number | null } | null,
  label: string,
  cashLive = true,
): PerpRead {
  if (!ctx || ctx.mark == null) {
    return {
      ctx: null, changePct: null, impliedPrice: null, impliedGap: null,
      verdict: "NO DATA", positioning: "—",
      note: `${label} perp feed unavailable.`,
    };
  }
  const chg = ctx.changePct;
  const prevClose = cash?.prevClose ?? null;
  const impliedPrice = prevClose != null && chg != null ? prevClose * (1 + chg / 100) : null;
  const impliedGap = impliedPrice != null && prevClose != null ? impliedPrice - prevClose : null;

  const cashChg = cashLive ? (cash?.changePct ?? null) : null;
  const verdict: PerpRead["verdict"] =
    chg == null || cashChg == null
      ? "NO DATA"
      : Math.abs(chg) <= FLAT || Math.abs(cashChg) <= FLAT
        ? "FLAT"
        : Math.sign(chg) === Math.sign(cashChg)
          ? "CONFIRMS"
          : "DIVERGENCE";

  const fund = ctx.fundingAnnualPct ?? 0;
  const prem = ctx.premiumPct ?? 0;
  const positioning: PerpRead["positioning"] =
    fund > 3 || prem > 0.05 ? "LONGS PAYING" : fund < -3 || prem < -0.05 ? "SHORTS PAYING" : "BALANCED";

  const dirWord = chg == null ? "flat" : chg > FLAT ? "bid" : chg < -FLAT ? "offered" : "flat";
  const note = !cashLive
    ? `${label} perp is the only live feed — cash market is closed, treat as weekend price discovery.`
    : verdict === "DIVERGENCE"
      ? `24/7 ${label} perp is ${dirWord} against the cash session — watch for a catch-up move.`
      : positioning === "LONGS PAYING"
        ? `${label} perp trading at a premium with longs paying funding — crowded upside.`
        : positioning === "SHORTS PAYING"
          ? `${label} perp at a discount with shorts paying funding — crowded downside.`
          : `${label} perp positioning is balanced; no crowding signal.`;

  return { ctx, changePct: chg, impliedPrice, impliedGap, verdict, positioning, note };
}

// ---------------------------------------------------------- NVDA focus block

export type NvdaFocus = {
  price: number | null;
  changePct: number | null;
  weightPct: number | null;
  /** Index points contribution in percentage points of SPY. */
  pp: number | null;
  /** Share (%) of the total absolute mega-cap contribution. */
  sharePct: number;
  role: "DRIVING" | "DRAGGING" | "SUPPORTING" | "OFFSETTING" | "NEUTRAL";
  roleLabel: string;
  levelNote: string | null;
  perp: PerpRead;
};

export function nvdaFocus(input: {
  quotes: Record<string, Quote>;
  weights: Record<string, number>;
  contribs: Contribution[];
  spyChangePct: number | null;
  /** Headline from the time-based level engine, if a tracked level is in play. */
  levelNote: string | null;
  perp: PerpCtx | null | undefined;
  cashLive?: boolean;
}): NvdaFocus {
  const q = input.quotes["NVDA"];
  const c = input.contribs.find((x) => x.symbol === "NVDA") ?? null;
  const totalAbs = input.contribs.reduce((a, x) => a + Math.abs(x.pp), 0);
  const sharePct = c && totalAbs > 0 ? (Math.abs(c.pp) / totalAbs) * 100 : 0;
  const spyDir = input.spyChangePct == null ? 0 : input.spyChangePct > FLAT ? 1 : input.spyChangePct < -FLAT ? -1 : 0;
  const nvDir = q?.changePct == null ? 0 : q.changePct > FLAT ? 1 : q.changePct < -FLAT ? -1 : 0;

  let role: NvdaFocus["role"] = "NEUTRAL";
  if (nvDir !== 0 && sharePct >= 25 && (spyDir === 0 || nvDir === spyDir)) {
    role = nvDir > 0 ? "DRIVING" : "DRAGGING";
  } else if (nvDir !== 0 && spyDir !== 0 && nvDir !== spyDir) {
    role = "OFFSETTING";
  } else if (nvDir !== 0) {
    role = "SUPPORTING";
  }
  const roleLabel =
    role === "DRIVING"
      ? `Carrying the tape — ${sharePct.toFixed(0)}% of mega-cap contribution`
      : role === "DRAGGING"
        ? `Dragging the tape — ${sharePct.toFixed(0)}% of mega-cap contribution`
        : role === "OFFSETTING"
          ? "Moving against the index — capping the move"
          : role === "SUPPORTING"
            ? "Participating, not dominant"
            : "Flat — not a factor right now";

  const price = q?.price ?? null;
  const levelNote = input.levelNote;


  return {
    price,
    changePct: q?.changePct ?? null,
    weightPct: input.weights["NVDA"] ?? null,
    pp: c?.pp ?? null,
    sharePct,
    role,
    roleLabel,
    levelNote,
    perp: analyzePerp(
      input.perp,
      { changePct: q?.changePct ?? null, prevClose: q?.prevClose ?? null },
      "NVDA",
      input.cashLive ?? true,
    ),
  };
}
