// SPY Market Internals engine (pure, client-safe).
//
// Three deliberately separate concepts:
//   DIRECT CONTRIBUTION — constituent weight x stock move (mega-caps only)
//   BREADTH             — how many names / sectors participate
//   QQQ CONFIRMATION    — independent confirmation, never a constituent
//   SECTOR REVERSAL     — proximity/reaction to technical levels
// TREND QUALITY combines them into "how well supported is the CURRENT move",
// which is explicitly NOT a directional prediction.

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
  ts: number | null;
};

export type BarFeatures = {
  vwap: number | null;
  ema9: number | null;
  prevDayHigh: number | null;
  prevDayLow: number | null;
  preHigh: number | null;
  preLow: number | null;
  orHigh: number | null;
  orLow: number | null;
  swingHighs: number[];
  swingLows: number[];
  /** Recent 5-minute bars, oldest → newest (max 12). */
  recent: { t: number; o: number; h: number; l: number; c: number; v: number }[];
  momentumSlowing: boolean;
  volumeFading: boolean;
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
  if (rows.length < 5) return null;

  const dayOf = (ms: number) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
  const minutesET = (ms: number) => {
    const p = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(ms));
    const h = Number(p.find((x) => x.type === "hour")?.value ?? 0);
    const m = Number(p.find((x) => x.type === "minute")?.value ?? 0);
    return h * 60 + m;
  };

  const today = dayOf(rows[rows.length - 1].t);
  const todayRows = rows.filter((r) => dayOf(r.t) === today);
  const priorRows = rows.filter((r) => dayOf(r.t) !== today);

  const rth = todayRows.filter((r) => minutesET(r.t) >= 570 && minutesET(r.t) < 960);
  const pre = todayRows.filter((r) => minutesET(r.t) < 570);
  const priorRth = priorRows.filter((r) => minutesET(r.t) >= 570 && minutesET(r.t) < 960);
  const openRange = rth.filter((r) => minutesET(r.t) < 600); // first 30 minutes

  const maxOf = (a: typeof rows) => (a.length ? Math.max(...a.map((r) => r.h)) : null);
  const minOf = (a: typeof rows) => (a.length ? Math.min(...a.map((r) => r.l)) : null);

  // Session VWAP over RTH bars.
  let pv = 0;
  let vol = 0;
  for (const r of rth) {
    const tp = (r.h + r.l + r.c) / 3;
    pv += tp * (r.v || 1);
    vol += r.v || 1;
  }
  const vwap = vol > 0 ? pv / vol : null;

  // EMA9 on 5-minute closes.
  const closes = rows.map((r) => r.c);
  let ema: number | null = null;
  const k = 2 / (9 + 1);
  for (const c of closes) ema = ema == null ? c : c * k + ema * (1 - k);

  // Fractal swings (3-bar) on the recent session.
  // Exclude the two most recent bars: the live bar always looks like a swing.
  const scope = (todayRows.length >= 14 ? todayRows : rows.slice(-60)).slice(0, -2);
  const swingHighs: number[] = [];
  const swingLows: number[] = [];
  for (let i = 1; i < scope.length - 1; i++) {
    if (scope[i].h >= scope[i - 1].h && scope[i].h >= scope[i + 1].h) swingHighs.push(scope[i].h);
    if (scope[i].l <= scope[i - 1].l && scope[i].l <= scope[i + 1].l) swingLows.push(scope[i].l);
  }

  const recent = rows.slice(-12);
  const ranges = recent.slice(-4).map((r) => Math.abs(r.c - r.o));
  const momentumSlowing =
    ranges.length === 4 && ranges[3] < ranges[1] && ranges[2] <= ranges[0] * 1.1;
  const vols = recent.slice(-6).map((r) => r.v);
  const volumeFading =
    vols.length === 6 && vols.slice(3).reduce((a, b) => a + b, 0) < vols.slice(0, 3).reduce((a, b) => a + b, 0);

  return {
    vwap,
    ema9: ema,
    prevDayHigh: maxOf(priorRth),
    prevDayLow: minOf(priorRth),
    preHigh: maxOf(pre),
    preLow: minOf(pre),
    orHigh: maxOf(openRange),
    orLow: minOf(openRange),
    swingHighs,
    swingLows,
    recent,
    momentumSlowing,
    volumeFading,
  };
}

// ------------------------------------------------------------------- analysis

export type Contribution = { symbol: string; changePct: number; weightPct: number; pp: number };

export type SectorSignal = {
  symbol: string;
  name: string;
  price: number | null;
  changePct: number | null;
  spWeight: number;
  /** Share (%) of the tracked sector move that this sector accounts for. */
  driverSharePct: number;
  status:
    | "HEALTHY"
    | "WATCH_RESISTANCE"
    | "WATCH_SUPPORT"
    | "REJECTION"
    | "BOUNCE"
    | "BREAKOUT"
    | "BREAKDOWN";
  statusLabel: string;
  nearestLabel: string | null;
  distancePct: number | null;
  risk: number;
  reasons: string[];
  priority: "HIGH" | "MEDIUM" | "LOW";
  partial: boolean;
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
  breadth: { up: number; down: number; flat: number; strongest: SectorSignal | null; weakest: SectorSignal | null };
  concentration: { symbol: string | null; sharePct: number; level: "LOW" | "MODERATE" | "HIGH"; note: string | null };
  leadership: "BROAD" | "MODERATELY BROAD" | "MIXED" | "CONCENTRATED" | "HIGHLY CONCENTRATED";
  leadershipLabel: string;
  trendQuality: { score: number; label: string; parts: { label: string; value: string; points: number }[] };
  perp: PerpRead;
  nvda: NvdaFocus;
  sectors: SectorSignal[];
  alerts: SectorSignal[];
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
  updatedAt: string;
}): Internals {
  const { quotes, features } = input;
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

  // ---- sector breadth + reversal watch
  const sectors = SECTORS.map((s) => sectorSignal(s, quotes[s.symbol], features[s.symbol] ?? null));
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

  // ---- sector reversal pressure on the current move
  const leadRisk = sectors
    .filter((s) => s.changePct != null && Math.sign(s.changePct) === (dir || 1))
    .reduce((a, s) => Math.max(a, s.risk * (s.driverSharePct / 100)), 0);
  const reversalRiskLabel = leadRisk >= 30 ? "Elevated" : leadRisk >= 15 ? "Moderate" : "Low";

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
      points: reversalRiskLabel === "Low" ? 10 : reversalRiskLabel === "Moderate" ? 5 : 0,
    },
  ];
  const score = dir === 0 ? Math.round(parts.reduce((a, p) => a + p.points, 0) * 0.6) : parts.reduce((a, p) => a + p.points, 0);
  const qualityLabel = score >= 75 ? "STRONG" : score >= 55 ? "SOLID" : score >= 40 ? "MIXED" : "FRAGILE";

  // ---- alert prioritisation: weight warnings by relevance to the SPY move
  for (const s of sectors) {
    const aligned = s.changePct != null && dir !== 0 && Math.sign(s.changePct) === dir;
    const influential = s.spWeight >= 0.09 || s.driverSharePct >= 15;
    if (s.status === "HEALTHY") {
      s.priority = "LOW";
    } else if (s.risk >= 60 && aligned && influential) {
      s.priority = "HIGH";
    } else if (s.risk >= 70 || (s.risk >= 50 && influential)) {
      s.priority = "MEDIUM";
    } else {
      s.priority = "LOW";
    }
  }
  const order = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
  const alerts = sectors
    .filter((s) => s.status !== "HEALTHY")
    .sort((a, b) => order[a.priority] - order[b.priority] || b.risk - a.risk);

  const statusLine = buildStatusLine({
    dir,
    leadership,
    leadershipLabel,
    qqqVerdict,
    reversalRiskLabel,
    alerts,
    concentration,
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
    ),
    nvda: nvdaFocus({
      quotes,
      weights,
      contribs,
      spyChangePct: spyChg,
      features,
      perp: input.perps?.[HL_NVDA],
    }),
    sectors,
    alerts,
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
  alerts: SectorSignal[];
  concentration: Internals["concentration"];
}): string {
  const high = a.alerts.find((s) => s.priority === "HIGH");
  if (high) {
    return `${a.dir >= 0 ? "Bullish" : "Bearish"} but ${high.symbol} is at a decision level — reversal risk rising.`;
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

// --------------------------------------------------------- sector level engine

type Level = { label: string; price: number; kind: "R" | "S" };

function sectorSignal(
  meta: { symbol: string; name: string; spWeight: number },
  q: Quote | undefined,
  f: BarFeatures | null,
): SectorSignal {
  const base: SectorSignal = {
    symbol: meta.symbol,
    name: meta.name,
    price: q?.price ?? null,
    changePct: q?.changePct ?? null,
    spWeight: meta.spWeight,
    driverSharePct: 0,
    status: "HEALTHY",
    statusLabel: "Healthy",
    nearestLabel: null,
    distancePct: null,
    risk: 0,
    reasons: [],
    priority: "LOW",
    partial: f == null,
  };
  const price = q?.price;
  if (!price) {
    base.statusLabel = "No data";
    return base;
  }

  const levels: Level[] = [];
  const add = (label: string, v: number | null | undefined) => {
    if (v == null || !isFinite(v) || v <= 0) return;
    levels.push({ label, price: v, kind: v >= price ? "R" : "S" });
  };
  add("Day High", q?.dayHigh);
  add("Day Low", q?.dayLow);
  add("Prev Close", q?.prevClose);
  add("Open", q?.open);
  if (f) {
    add("Prev Day High", f.prevDayHigh);
    add("Prev Day Low", f.prevDayLow);
    add("Premarket High", f.preHigh);
    add("Premarket Low", f.preLow);
    add("Opening Range High", f.orHigh);
    add("Opening Range Low", f.orLow);
    add("VWAP", f.vwap);
    for (const [label, arr] of [["Swing Level", f.swingHighs], ["Swing Level", f.swingLows]] as const) {
      const cluster = clusterLevels(arr, price);
      cluster.forEach((c) => add(`${label}${c.tests >= 2 ? ` x${Math.min(c.tests, 5)}` : ""}`, c.price));
    }
  }
  // Round-number magnets.
  const step = price >= 200 ? 5 : 1;
  add("Round Number", Math.round(price / step) * step);

  if (!levels.length) return base;

  // Drop levels that are effectively the current tick — they carry no information.
  const withDist = levels
    .map((l) => ({ ...l, distPct: ((l.price - price) / price) * 100 }))
    .filter((l) => Math.abs(l.distPct) >= 0.03);
  if (!withDist.length) return base;
  const nearest = withDist.reduce((a, b) => (Math.abs(b.distPct) < Math.abs(a.distPct) ? b : a));
  const cluster = withDist.filter((l) => Math.abs(l.distPct - nearest.distPct) <= 0.15);
  const dist = Math.abs(nearest.distPct);

  const reasons: string[] = [];
  let risk = 0;
  if (dist <= 0.05) risk += 40;
  else if (dist <= 0.15) risk += 32;
  else if (dist <= 0.3) risk += 22;
  else if (dist <= 0.5) risk += 12;
  if (dist <= 0.5) {
    reasons.push(`${dist.toFixed(2)}% ${nearest.distPct >= 0 ? "below" : "above"} ${nearest.label}`);
  }
  if (cluster.length > 1) {
    risk += Math.min(24, (cluster.length - 1) * 8);
    reasons.push(`${cluster.length} levels clustered (${cluster.map((c) => c.label).slice(0, 3).join(", ")})`);
  }

  let status: SectorSignal["status"] = dist <= 0.5 ? (nearest.kind === "R" ? "WATCH_RESISTANCE" : "WATCH_SUPPORT") : "HEALTHY";

  if (f) {
    const tests = countTests(f, nearest.price);
    if (tests >= 2) {
      risk += 10;
      reasons.push(`${tests} tests of this level`);
    }
    if (f.momentumSlowing) {
      risk += 8;
      reasons.push("Momentum slowing");
    }
    if (f.volumeFading) {
      risk += 5;
      reasons.push("Volume fading into the level");
    }
    if (f.ema9 != null) {
      const ext = ((price - f.ema9) / f.ema9) * 100;
      if (Math.abs(ext) >= 0.6) {
        risk += 8;
        reasons.push(`Extended ${ext > 0 ? "above" : "below"} EMA9 (${ext.toFixed(2)}%)`);
      }
    }
    const ev = dist <= 0.35 ? confirmEvent(f, nearest, price) : null;
    if (ev) {
      status = ev.status;
      risk = Math.min(100, risk + ev.riskAdd);
      reasons.unshift(ev.reason);
    }
  }

  base.status = status;
  base.risk = Math.max(0, Math.min(100, Math.round(risk)));
  base.reasons = reasons;
  base.nearestLabel = nearest.label;
  base.distancePct = nearest.distPct;
  base.statusLabel = statusText(status, nearest.label);
  return base;
}

function statusText(status: SectorSignal["status"], level: string | null): string {
  switch (status) {
    case "REJECTION":
      return `Rejection detected at ${level ?? "level"}`;
    case "BOUNCE":
      return `Bounce detected at ${level ?? "level"}`;
    case "BREAKOUT":
      return `Breakout above ${level ?? "level"}`;
    case "BREAKDOWN":
      return `Breakdown below ${level ?? "level"}`;
    case "WATCH_RESISTANCE":
      return `Watch — near ${level ?? "resistance"}`;
    case "WATCH_SUPPORT":
      return `Watch — near ${level ?? "support"}`;
    default:
      return "Healthy";
  }
}

function clusterLevels(values: number[], price: number): { price: number; tests: number }[] {
  const out: { price: number; tests: number }[] = [];
  const tol = price * 0.0015;
  for (const v of values) {
    const hit = out.find((o) => Math.abs(o.price - v) <= tol);
    if (hit) {
      hit.price = (hit.price * hit.tests + v) / (hit.tests + 1);
      hit.tests += 1;
    } else out.push({ price: v, tests: 1 });
  }
  return out
    .filter((o) => o.tests >= 2 || Math.abs(o.price - price) / price <= 0.005)
    .sort((a, b) => b.tests - a.tests)
    .slice(0, 3);
}

function countTests(f: BarFeatures, level: number): number {
  const tol = level * 0.0012;
  return f.recent.filter((b) => b.h >= level - tol && b.l <= level + tol).length;
}

/** Upgrade WATCH to a confirmed event only with actual price evidence. */
function confirmEvent(
  f: BarFeatures,
  nearest: { label: string; price: number; kind: "R" | "S" },
  price: number,
): { status: SectorSignal["status"]; riskAdd: number; reason: string } | null {
  const bars = f.recent;
  if (bars.length < 4) return null;
  const last = bars[bars.length - 1];
  const prior = bars.slice(-4, -1);
  const lvl = nearest.price;
  const tol = lvl * 0.0008;
  const ema = f.ema9;

  const pokedAbove = prior.some((b) => b.h > lvl + tol) || last.h > lvl + tol;
  const pokedBelow = prior.some((b) => b.l < lvl - tol) || last.l < lvl - tol;
  const closedAbove = last.c > lvl + tol;
  const closedBelow = last.c < lvl - tol;
  const lowerHigh = bars.length >= 3 && last.h < bars[bars.length - 2].h && bars[bars.length - 2].h < bars[bars.length - 3].h;
  const higherLow = bars.length >= 3 && last.l > bars[bars.length - 2].l && bars[bars.length - 2].l > bars[bars.length - 3].l;
  const lostEma = ema != null && price < ema;
  const heldEma = ema != null && price > ema;
  const acceptedAbove = bars.slice(-2).every((b) => b.c > lvl + tol);
  const acceptedBelow = bars.slice(-2).every((b) => b.c < lvl - tol);

  if (nearest.kind === "R") {
    if (pokedAbove && !closedAbove && lowerHigh) {
      return { status: "REJECTION", riskAdd: 20, reason: `Rejected at ${nearest.label}${lostEma ? " and lost EMA9" : ""}` };
    }
    if (acceptedAbove && higherLow) {
      return { status: "BREAKOUT", riskAdd: 0, reason: `Accepted above ${nearest.label} with a holding retest` };
    }
  }
  if (nearest.kind === "S") {
    if (pokedBelow && !closedBelow && higherLow) {
      return { status: "BOUNCE", riskAdd: 0, reason: `Bounced from ${nearest.label}${heldEma ? " and reclaimed EMA9" : ""}` };
    }
    if (acceptedBelow && lowerHigh) {
      return { status: "BREAKDOWN", riskAdd: 18, reason: `Accepted below ${nearest.label} with a failed reclaim` };
    }
  }
  return null;
}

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

  const cashChg = cash?.changePct ?? null;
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
  const note =
    verdict === "DIVERGENCE"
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
  features: Record<string, BarFeatures | null>;
  perp: PerpCtx | null | undefined;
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

  // Nearest technical level from intraday bars, if available.
  const f = input.features["NVDA"] ?? null;
  let levelNote: string | null = null;
  const price = q?.price ?? null;
  if (f && price) {
    const cands: { label: string; v: number | null }[] = [
      { label: "VWAP", v: f.vwap },
      { label: "EMA9", v: f.ema9 },
      { label: "Prev Day High", v: f.prevDayHigh },
      { label: "Prev Day Low", v: f.prevDayLow },
      { label: "Opening Range High", v: f.orHigh },
      { label: "Opening Range Low", v: f.orLow },
    ].filter((x) => x.v != null && isFinite(x.v as number));
    if (cands.length) {
      const near = cands
        .map((x) => ({ label: x.label, distPct: (((x.v as number) - price) / price) * 100 }))
        .reduce((a, b) => (Math.abs(b.distPct) < Math.abs(a.distPct) ? b : a));
      levelNote = `${Math.abs(near.distPct).toFixed(2)}% ${near.distPct >= 0 ? "below" : "above"} ${near.label}`;
    }
  }

  return {
    price,
    changePct: q?.changePct ?? null,
    weightPct: input.weights["NVDA"] ?? null,
    pp: c?.pp ?? null,
    sharePct,
    role,
    roleLabel,
    levelNote,
    perp: analyzePerp(input.perp, { changePct: q?.changePct ?? null, prevClose: q?.prevClose ?? null }, "NVDA"),
  };
}
