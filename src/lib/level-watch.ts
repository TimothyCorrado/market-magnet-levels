// Objective time-based HIGH / LOW level engine for the Sector Reversal Watch.
//
// ONLY these levels exist here — intraday, current/previous week, current/previous
// month and 6-month extremes. No VWAP, EMA, opening range, round numbers or
// swing/inferred zones anywhere in the scoring or the labels.

export type DailyBar = { t: number; h: number; l: number; c: number };
export type IntraBar = { t: number; o: number; h: number; l: number; c: number; v: number };

export type LevelKind = "HIGH" | "LOW";

export type TimeLevel = {
  key: string;
  label: string;
  price: number;
  kind: LevelKind;
  /** Relative importance of the timeframe (higher = more important). */
  tier: number;
};

export type LevelSet = {
  levels: TimeLevel[];
  /** Average daily range as % of price over the recent window (volatility scale). */
  avgRangePct: number | null;
};

export type Reaction =
  | "APPROACHING"
  | "BULLISH_REVERSAL"
  | "BULLISH_BREAKOUT"
  | "BEARISH_REVERSAL"
  | "BEARISH_BREAKDOWN";

export type Tone = "GREEN" | "RED" | "NEUTRAL";

export type LevelSignal = {
  symbol: string;
  name: string;
  isDriver: boolean;
  price: number | null;
  changePct: number | null;
  spWeight: number;
  driverSharePct: number;
  level: TimeLevel | null;
  distance: number | null;
  distancePct: number | null;
  reaction: Reaction | null;
  tone: Tone;
  headline: string;
  /** Internal ranking score — expanded details only. */
  score: number;
  reasons: string[];
  /** Other tracked levels for the expanded panel. */
  allLevels: { label: string; price: number; distance: number; distancePct: number }[];
  partial: boolean;
};

const TIER: Record<string, number> = {
  "6-Month": 100,
  Month: 82,
  "Previous Month": 70,
  Week: 56,
  "Previous Week": 44,
  Intraday: 30,
};

const NY = "America/New_York";
const dayKey = (ms: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(ms),
  );

function weekKeyOf(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay()); // back to Sunday
  return dt.toISOString().slice(0, 10);
}

function extremes(bars: DailyBar[]): { h: number; l: number } | null {
  if (!bars.length) return null;
  return { h: Math.max(...bars.map((b) => b.h)), l: Math.min(...bars.map((b) => b.l)) };
}

/** Builds the tracked level set from ~6 months of daily bars plus the live session. */
export function buildLevels(
  daily: DailyBar[],
  session: { price: number | null; dayHigh: number | null; dayLow: number | null },
): LevelSet {
  const rows = daily.filter((b) => isFinite(b.h) && isFinite(b.l)).sort((a, b) => a.t - b.t);
  const levels: TimeLevel[] = [];
  const push = (key: string, group: string, kind: LevelKind, price: number | null | undefined) => {
    if (price == null || !isFinite(price) || price <= 0) return;
    levels.push({ key, label: `${group} ${kind === "HIGH" ? "High" : "Low"}`, price, kind, tier: TIER[group] ?? 20 });
  };

  // Intraday — prefer the live session stats, fall back to today's daily bar.
  const todayKey = rows.length ? dayKey(rows[rows.length - 1].t) : null;
  const todayBar = rows.length && dayKey(rows[rows.length - 1].t) === todayKey ? rows[rows.length - 1] : null;
  push("intra-h", "Intraday", "HIGH", session.dayHigh ?? todayBar?.h ?? null);
  push("intra-l", "Intraday", "LOW", session.dayLow ?? todayBar?.l ?? null);

  if (rows.length) {
    const withKeys = rows.map((b) => {
      const d = dayKey(b.t);
      return { ...b, day: d, week: weekKeyOf(d), month: d.slice(0, 7) };
    });
    const curWeek = withKeys[withKeys.length - 1].week;
    const curMonth = withKeys[withKeys.length - 1].month;
    const weeks = Array.from(new Set(withKeys.map((b) => b.week))).sort();
    const months = Array.from(new Set(withKeys.map((b) => b.month))).sort();
    const prevWeek = weeks[weeks.indexOf(curWeek) - 1] ?? null;
    const prevMonth = months[months.indexOf(curMonth) - 1] ?? null;

    const cw = extremes(withKeys.filter((b) => b.week === curWeek));
    const pw = prevWeek ? extremes(withKeys.filter((b) => b.week === prevWeek)) : null;
    const cm = extremes(withKeys.filter((b) => b.month === curMonth));
    const pm = prevMonth ? extremes(withKeys.filter((b) => b.month === prevMonth)) : null;
    const six = extremes(withKeys);

    push("wk-h", "Week", "HIGH", cw?.h);
    push("wk-l", "Week", "LOW", cw?.l);
    push("pwk-h", "Previous Week", "HIGH", pw?.h);
    push("pwk-l", "Previous Week", "LOW", pw?.l);
    push("mo-h", "Month", "HIGH", cm?.h);
    push("mo-l", "Month", "LOW", cm?.l);
    push("pmo-h", "Previous Month", "HIGH", pm?.h);
    push("pmo-l", "Previous Month", "LOW", pm?.l);
    push("6m-h", "6-Month", "HIGH", six?.h);
    push("6m-l", "6-Month", "LOW", six?.l);
  }

  const recent = rows.slice(-20);
  const avgRangePct = recent.length
    ? (recent.reduce((a, b) => a + (b.h - b.l) / ((b.h + b.l) / 2), 0) / recent.length) * 100
    : null;

  return { levels, avgRangePct };
}

/** Volatility-adjusted "near" threshold, in %. */
export function proximityThreshold(avgRangePct: number | null): number {
  const base = avgRangePct == null ? 1.2 : avgRangePct;
  return Math.min(0.8, Math.max(0.15, base * 0.28));
}

function classify(
  level: TimeLevel,
  price: number,
  bars: IntraBar[],
  session: { dayHigh: number | null; dayLow: number | null },
): { reaction: Reaction; reasons: string[] } | null {
  const lvl = level.price;
  const tol = lvl * 0.0008;
  const recent = bars.slice(-8);
  const last = recent[recent.length - 1] ?? null;
  const lowerHighs =
    recent.length >= 3 &&
    recent[recent.length - 1].h < recent[recent.length - 2].h &&
    recent[recent.length - 2].h < recent[recent.length - 3].h;
  const higherLows =
    recent.length >= 3 &&
    recent[recent.length - 1].l > recent[recent.length - 2].l &&
    recent[recent.length - 2].l > recent[recent.length - 3].l;

  const pokedAbove = recent.some((b) => b.h > lvl + tol) || (session.dayHigh != null && session.dayHigh > lvl + tol);
  const pokedBelow = recent.some((b) => b.l < lvl - tol) || (session.dayLow != null && session.dayLow < lvl - tol);
  const acceptedAbove = last ? recent.slice(-2).every((b) => b.c > lvl + tol) : price > lvl + tol * 2;
  const acceptedBelow = last ? recent.slice(-2).every((b) => b.c < lvl - tol) : price < lvl - tol * 2;

  if (level.kind === "HIGH") {
    if (pokedAbove && price < lvl - tol) {
      return {
        reaction: "BEARISH_REVERSAL",
        reasons: [
          `Traded above ${level.label} and failed to hold`,
          ...(lowerHighs ? ["Making lower short-term highs"] : []),
        ],
      };
    }
    if (acceptedAbove && price > lvl + tol) {
      return {
        reaction: "BULLISH_BREAKOUT",
        reasons: [`Accepted above ${level.label}`, ...(higherLows ? ["Holding higher lows above the level"] : [])],
      };
    }
  } else {
    if (pokedBelow && price > lvl + tol) {
      return {
        reaction: "BULLISH_REVERSAL",
        reasons: [
          `Broke ${level.label} and reclaimed it`,
          ...(higherLows ? ["Making higher short-term lows"] : []),
        ],
      };
    }
    if (acceptedBelow && price < lvl - tol) {
      return {
        reaction: "BEARISH_BREAKDOWN",
        reasons: [`Accepted below ${level.label}`, ...(lowerHighs ? ["No reclaim attempt yet"] : [])],
      };
    }
  }
  return null;
}

export function toneOf(r: Reaction | null): Tone {
  if (r === "BULLISH_REVERSAL" || r === "BULLISH_BREAKOUT") return "GREEN";
  if (r === "BEARISH_REVERSAL" || r === "BEARISH_BREAKDOWN") return "RED";
  return "NEUTRAL";
}

function headlineOf(r: Reaction | null, level: TimeLevel | null, distancePct: number | null): string {
  if (!level) return "No tracked level nearby";
  switch (r) {
    case "BEARISH_REVERSAL":
      return `Bearish Reversal at ${level.label}`;
    case "BEARISH_BREAKDOWN":
      return `Bearish Breakdown below ${level.label}`;
    case "BULLISH_REVERSAL":
      return `Bullish Reversal at ${level.label}`;
    case "BULLISH_BREAKOUT":
      return `Bullish Breakout above ${level.label}`;
    default:
      return `Near ${level.label}${distancePct == null ? "" : ` · ${Math.abs(distancePct).toFixed(2)}% away`}`;
  }
}

/** Evaluates one symbol against its tracked time-based levels. */
export function evaluateLevels(input: {
  symbol: string;
  name: string;
  spWeight: number;
  driverSharePct?: number;
  isDriver?: boolean;
  quote: { price: number | null; changePct: number | null; dayHigh: number | null; dayLow: number | null } | undefined;
  daily: DailyBar[] | null;
  intraday: IntraBar[] | null;
}): LevelSignal {
  const q = input.quote;
  const price = q?.price ?? null;
  const base: LevelSignal = {
    symbol: input.symbol,
    name: input.name,
    isDriver: !!input.isDriver,
    price,
    changePct: q?.changePct ?? null,
    spWeight: input.spWeight,
    driverSharePct: input.driverSharePct ?? 0,
    level: null,
    distance: null,
    distancePct: null,
    reaction: null,
    tone: "NEUTRAL",
    headline: "No tracked level nearby",
    score: 0,
    reasons: [],
    allLevels: [],
    partial: !input.daily || input.daily.length === 0,
  };
  if (!price) return base;

  const { levels, avgRangePct } = buildLevels(input.daily ?? [], {
    price,
    dayHigh: q?.dayHigh ?? null,
    dayLow: q?.dayLow ?? null,
  });
  if (!levels.length) return base;

  const threshold = proximityThreshold(avgRangePct);
  const bars = input.intraday ?? [];
  const session = { dayHigh: q?.dayHigh ?? null, dayLow: q?.dayLow ?? null };

  const scored = levels.map((l) => {
    const distance = l.price - price;
    const distancePct = (distance / price) * 100;
    const ev = Math.abs(distancePct) <= Math.max(threshold * 2, 0.6) ? classify(l, price, bars, session) : null;
    const proximity = Math.max(0, 1 - Math.abs(distancePct) / Math.max(threshold, 0.05));
    const relevance = Math.min(25, input.driverSharePct ?? 0) + (input.isDriver ? 20 : 0);
    const score = l.tier * 0.5 + proximity * 35 + (ev ? 30 : 0) + relevance;
    return { level: l, distance, distancePct, ev, score };
  });

  const best = scored
    .filter((s) => s.ev != null || Math.abs(s.distancePct) <= threshold)
    .sort((a, b) => b.score - a.score)[0];

  base.allLevels = scored
    .slice()
    .sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct))
    .map((s) => ({ label: s.level.label, price: s.level.price, distance: s.distance, distancePct: s.distancePct }));

  if (!best) return base;

  base.level = best.level;
  base.distance = best.distance;
  base.distancePct = best.distancePct;
  base.reaction = best.ev?.reaction ?? "APPROACHING";
  base.tone = toneOf(best.ev?.reaction ?? null);
  base.headline = headlineOf(best.ev?.reaction ?? null, best.level, best.distancePct);
  base.score = Math.round(best.score);
  base.reasons = [
    `${Math.abs(best.distance).toFixed(2)} (${Math.abs(best.distancePct).toFixed(2)}%) ${
      best.distance >= 0 ? "below" : "above"
    } ${best.level.label} ${best.level.price.toFixed(2)}`,
    ...(best.ev?.reasons ?? []),
    ...(input.isDriver ? ["Primary SPY driver — elevated priority"] : []),
  ];
  return base;
}
