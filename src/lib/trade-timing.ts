// Trade Timing Window — educational market-structure timing context.
//
// Answers "when may conditions be better for EVALUATING an entry?" and never
// "should I buy calls or puts?". Direction stays entirely with the Positioning
// Bias / Gamma Regime engines. Nothing here is advice, a signal, or a
// guarantee — every string is phrased as historical / structural context.
//
// All wall-clock reasoning is America/Chicago (CT), DST-resolved via Intl.

import {
  catalystStatus,
  ctToday,
  type Catalyst,
  type CatalystKind,
} from "./market-catalysts";

const CT = "America/Chicago";

/* ─────────────────────────────── time / session ─────────────────────────── */

type Civil = { y: number; m: number; d: number };

const addDays = (c: Civil, n: number): Civil => {
  const d = new Date(Date.UTC(c.y, c.m - 1, c.d + n));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
};
const dow = (c: Civil) => new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay();
const isWeekend = (c: Civil) => dow(c) === 0 || dow(c) === 6;

export function fmtClockCT(at: Date): string {
  return `${new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at)} CT`;
}

export function fmtDayClockCT(at: Date, now: Date = new Date()): string {
  const key = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: CT, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const t = ctToday(now);
  const todayK = key(now);
  const tomorrowK = `${addDays(t, 1).y}-${String(addDays(t, 1).m).padStart(2, "0")}-${String(addDays(t, 1).d).padStart(2, "0")}`;
  const k = key(at);
  const day =
    k === todayK
      ? "Today"
      : k === tomorrowK
        ? "Tomorrow"
        : new Intl.DateTimeFormat("en-US", { timeZone: CT, weekday: "short" }).format(at);
  return `${day} after ${fmtClockCT(at)}`;
}

export type SessionPhase =
  | "Pre-Market"
  | "Opening"
  | "Mid-Morning"
  | "Midday"
  | "Final Hour"
  | "After-Hours"
  | "Closed";

export type SessionInfo = {
  phase: SessionPhase;
  /** Regular US equity/option trading hours (8:30 AM–3:00 PM CT). */
  regularHours: boolean;
  /** Educational liquidity label for the current window. */
  liquidityLabel: string;
  liquidityNote: string;
  /** 0–1 quality multiplier used by the timing score. */
  liquidityScore: number;
  /** Suggested cleaner window for the day. */
  betterWindow: string;
};

/** Minutes since CT midnight. */
function ctMinutes(now: Date): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  const [h, m] = p.split(":").map(Number);
  return (h % 24) * 60 + m;
}

export function getSession(now: Date = new Date()): SessionInfo {
  const c = ctToday(now);
  const min = ctMinutes(now);
  if (isWeekend(c)) {
    return {
      phase: "Closed",
      regularHours: false,
      liquidityLabel: "Market Closed",
      liquidityNote: "Options markets are closed for the weekend. Quotes shown are last-known values.",
      liquidityScore: 0,
      betterWindow: "Next regular session, 8:30 AM–3:00 PM CT",
    };
  }
  const mk = (
    phase: SessionPhase,
    regularHours: boolean,
    liquidityLabel: string,
    liquidityNote: string,
    liquidityScore: number,
  ): SessionInfo => ({
    phase,
    regularHours,
    liquidityLabel,
    liquidityNote,
    liquidityScore,
    betterWindow: "Potentially better liquidity: 9:00–11:00 AM CT",
  });

  if (min < 8 * 60 + 30)
    return mk(
      "Pre-Market",
      false,
      "Pre-Market",
      "Futures and shares may move, but option liquidity is thin or unavailable until the regular session opens.",
      0.25,
    );
  if (min < 9 * 60)
    return mk(
      "Opening",
      true,
      "High Price Discovery",
      "Volatility and bid/ask spreads may be elevated immediately after the open.",
      0.6,
    );
  if (min < 11 * 60)
    return mk(
      "Mid-Morning",
      true,
      "Potentially Cleaner Liquidity",
      "Opening imbalances have had time to settle while liquidity remains active.",
      1,
    );
  if (min < 13 * 60)
    return mk(
      "Midday",
      true,
      "Possible Slow / Theta Window",
      "Volume may decline and short-dated long premium may decay during range-bound trading.",
      0.7,
    );
  if (min < 15 * 60)
    return mk(
      "Final Hour",
      true,
      "Higher Activity",
      "Closing flows, dealer hedging, and 0DTE sensitivity may increase price movement.",
      0.75,
    );
  return mk(
    "After-Hours",
    false,
    "After-Hours",
    "The regular options session has closed. Underlying shares and futures may still react.",
    0.15,
  );
}

/* ─────────────────────────────── inputs ─────────────────────────────────── */

export type StrategyType = "long_premium" | "short_premium";

export type TradeTimingInputs = {
  /** Selected underlying for the timing read. */
  symbol: "SPY" | "SPX" | "QQQ" | "XSP" | "ES" | "MES";
  /** Days to expiration of the selected contract. */
  dte: number;
  strategy: StrategyType;
  /** Optional liquidity telemetry when available. */
  spreadPct?: number;
  optionVolume?: number;
  quotesStale?: boolean;
  /** Age of the underlying data feed, ms. */
  dataAgeMs?: number;
};

/* ───────────────── extended / global trading sessions ───────────────────── */

export type ExtendedSession = {
  /** The product has a supported session beyond regular US equity hours. */
  supported: boolean;
  /** That extended session is open right now. */
  open: boolean;
  /** Short label for the extended window, e.g. "Cboe global trading hours". */
  label: string;
  /** When the extended window next opens / reopens, in plain CT language. */
  nextOpen: string;
  /** Educational caveat shown whenever extended access is referenced. */
  caveat: string;
};

/**
 * Product-specific session map. America/Chicago wall clock, DST-resolved
 * because ctMinutes()/ctToday() both read through Intl in the CT zone.
 *
 * SPX / XSP — Cboe global trading hours run overnight Sun–Fri, roughly
 *   7:00 PM CT to 8:15 AM CT, alongside the regular 8:30 AM–3:15 PM session.
 * ES / MES  — CME Globex runs Sun 5:00 PM CT to Fri 4:00 PM CT with a daily
 *   maintenance break from 4:00 PM to 5:00 PM CT.
 * SPY / QQQ — listed options remain a regular-session product.
 */
function extendedSession(
  symbol: TradeTimingInputs["symbol"],
  now: Date,
): ExtendedSession {
  const c = ctToday(now);
  const min = ctMinutes(now);
  const day = dow(c); // 0 Sun … 6 Sat

  if (symbol === "ES" || symbol === "MES") {
    // Open: Sun ≥17:00 through Fri 16:00, minus the 16:00–17:00 break.
    const inBreak = day >= 1 && day <= 5 && min >= 16 * 60 && min < 17 * 60;
    const open =
      (day === 0 && min >= 17 * 60) ||
      (day >= 1 && day <= 4 && !inBreak) ||
      (day === 5 && min < 16 * 60);
    return {
      supported: true,
      open,
      label: "CME Globex extended futures session",
      nextOpen: inBreak
        ? "After the 5:00 PM CT maintenance break ends"
        : day === 6 || (day === 5 && min >= 16 * 60)
          ? "Sunday 5:00 PM CT, when Globex reopens"
          : "Tonight, once the overnight Globex session resumes",
      caveat:
        "Globex trades nearly 24 hours with a 4:00–5:00 PM CT maintenance break. Overnight liquidity may be thinner and bid/ask spreads may be wider.",
    };
  }

  if (symbol === "SPX" || symbol === "XSP") {
    // Cboe global trading hours: Sun 7:00 PM CT → Fri 8:15 AM CT, overnight only.
    const overnight = min >= 19 * 60 || min < 8 * 60 + 15;
    const open =
      (day === 0 && min >= 19 * 60) ||
      (day >= 1 && day <= 4 && overnight) ||
      (day === 5 && min < 8 * 60 + 15);
    return {
      supported: true,
      open,
      label: "Cboe global trading hours (overnight index session)",
      nextOpen:
        day === 6 || (day === 5 && min >= 8 * 60 + 15)
          ? "Sunday 7:00 PM CT, when the global session reopens"
          : "Tonight after 7:00 PM CT, when the global session opens",
      caveat:
        "Cboe global trading hours are broker-dependent. Overnight liquidity may be thinner and bid/ask spreads may be wider, so limit orders are strongly preferred.",
    };
  }

  return {
    supported: false,
    open: false,
    label: "Regular-session product",
    nextOpen: "Next regular session, 8:30 AM–3:00 PM CT",
    caveat:
      "Listed options on this product quote during the regular session; shares and futures may still react outside those hours.",
  };
}


/* ─────────────────────────────── theta ──────────────────────────────────── */

export type ThetaBand = "Minimal" | "Moderate" | "High" | "Extreme";

export type ThetaRead = {
  band: ThetaBand;
  label: string;
  note: string;
  /** 0–1 drag applied to the timing score while waiting. */
  drag: number;
};

export function computeTheta(
  dte: number,
  strategy: StrategyType,
  waitingHours: number,
  symbol: string,
): ThetaRead {
  const waitingLong = waitingHours >= 6;
  if (dte <= 1) {
    return {
      band: "Extreme",
      label: "Extreme for 0–1 DTE",
      note:
        strategy === "long_premium"
          ? `0–1 DTE long premium carries extreme theta and gamma sensitivity. Value may erode rapidly if ${symbol} stays range-bound, and no period should be treated as low risk.`
          : `0–1 DTE short premium carries extreme gamma sensitivity. Small moves in ${symbol} can change risk faster than decay collects.`,
      drag: 1,
    };
  }
  if (dte <= 6) {
    return {
      band: "High",
      label: "High for 2–6 DTE",
      note:
        strategy === "long_premium"
          ? `Short-dated long premium may decay quickly if ${symbol} remains range-bound while traders wait. Holding through a quiet waiting period without a clear thesis increases exposure.`
          : `Decay works in favor of short premium here, but gamma risk rises quickly into expiration and event gaps can outweigh the credit.`,
      drag: waitingLong ? 0.8 : 0.6,
    };
  }
  if (dte <= 21) {
    return {
      band: "Moderate",
      label: "Moderate for 7–21 DTE",
      note:
        strategy === "long_premium"
          ? "Theta sensitivity is moderate. Waiting several days may still materially affect premium, especially over weekends and holidays."
          : "Moderate decay accrual. Event gaps remain the dominant risk rather than day-to-day decay.",
      drag: waitingLong ? 0.45 : 0.3,
    };
  }
  return {
    band: "Minimal",
    label: "Lower for 22+ DTE",
    note:
      "Theta is generally less urgent at this expiration, so timing can focus more on price level, catalyst risk, and liquidity than on decay.",
    drag: 0.1,
  };
}

/* ─────────────────────────── timing states ──────────────────────────────── */

export type TimingState =
  | "Favorable Evaluation Window"
  | "Wait for Confirmation"
  | "Wait for Initial Reaction"
  | "Elevated Entry Risk"
  | "Avoid Pre-Event Entry"
  | "Elevated Overnight Risk"
  | "Extended-Hours Only"
  | "Multiple Review Windows"
  | "Underlying Moving — Options Session Closed"
  | "Theta Risk Increasing"
  | "No Clear Timing Advantage"
  | "Timing Assessment Unavailable";

export const TIMING_ICON: Record<TimingState, string> = {
  "Favorable Evaluation Window": "🟢",
  "Wait for Confirmation": "🟡",
  "Wait for Initial Reaction": "🟡",
  "Elevated Entry Risk": "🟠",
  "Avoid Pre-Event Entry": "🔴",
  "Elevated Overnight Risk": "🔴",
  "Extended-Hours Only": "🌙",
  "Multiple Review Windows": "🟡",
  "Underlying Moving — Options Session Closed": "🌙",
  "Theta Risk Increasing": "⏳",
  "No Clear Timing Advantage": "⚪",
  "Timing Assessment Unavailable": "⚪",
};

export const TIMING_TONE: Record<TimingState, string> = {
  "Favorable Evaluation Window": "text-emerald-300",
  "Wait for Confirmation": "text-amber-300",
  "Wait for Initial Reaction": "text-amber-300",
  "Elevated Entry Risk": "text-orange-300",
  "Avoid Pre-Event Entry": "text-rose-300",
  "Elevated Overnight Risk": "text-rose-300",
  "Extended-Hours Only": "text-sky-300",
  "Multiple Review Windows": "text-amber-300",
  "Underlying Moving — Options Session Closed": "text-sky-300",
  "Theta Risk Increasing": "text-amber-300",
  "No Clear Timing Advantage": "text-muted-foreground",
  "Timing Assessment Unavailable": "text-muted-foreground",
};

export const TIMING_DISCLAIMER =
  "This timing indicator provides educational market-structure context. It is not a recommendation to enter, exit, or hold a trade.";

export type TradeTiming = {
  state: TimingState;
  reason: string;
  /** Optional list of distinct review windows (e.g. regular + extended session). */
  windows?: string[];
  /** e.g. "Tomorrow after 1:35 PM CT" */
  nextReview: string;
  nextReviewNote?: string;
  theta: ThetaRead;
  session: SessionInfo;
  /** 0–100 educational timing-mechanics score, null when unavailable. */
  score: number | null;
  scoreLabel: string;
  positives: string[];
  negatives: string[];
  /** Missing / unreliable inputs that blocked a full read. */
  missing: string[];
  nextCatalyst: Catalyst | null;
  hoursToCatalyst: number | null;
  extendedHours: string;
  overnightRisk: string;
  ivRisk: string;
  liquidity: string;
};

const TIER1: CatalystKind[] = ["fomc", "powell", "cpi", "nfp", "core_pce"];
const isTier1 = (c: Catalyst) => TIER1.includes(c.kind) || c.kind === "earnings_mega";

/** Event-specific post-release review delay in minutes. */
function reviewDelayMin(c: Catalyst): { min: number; note: string } {
  switch (c.kind) {
    case "fomc":
      // 1:00 PM decision, 1:30 PM press conference — structure usually needs the presser.
      return {
        min: 95,
        note: "Allow the initial reaction and Powell headlines to develop before evaluating an entry.",
      };
    case "powell":
      return { min: 45, note: "Headline risk persists through the press conference." };
    case "cpi":
    case "core_pce":
      return {
        min: 65,
        note: "Regular trading begins at 8:30 AM CT; spreads and price discovery typically improve after the first few minutes.",
      };
    case "nfp":
      return {
        min: 65,
        note: "Futures and premarket prices react before regular option liquidity is available.",
      };
    case "earnings_mega":
      return { min: 60, note: "Allow the gap to settle and spreads to normalize after the open." };
    default:
      return { min: 30, note: "Allow spreads, direction, and volatility to stabilize." };
  }
}

function scoreLabelFor(n: number): string {
  if (n >= 75) return "Favorable mechanics";
  if (n >= 55) return "Moderate";
  if (n >= 35) return "Challenging";
  return "Poor";
}

export function computeTradeTiming(
  events: Catalyst[],
  inputs: TradeTimingInputs,
  now: Date = new Date(),
): TradeTiming {
  const t = now.getTime();
  const session = getSession(now);
  const positives: string[] = [];
  const negatives: string[] = [];
  const missing: string[] = [];

  const future = events
    .filter((e) => e.at.getTime() >= t)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const nextTier1 = future.find(isTier1) ?? null;
  const nextAny = future.find((e) => e.impact >= 3) ?? null;
  const nextCatalyst = nextTier1 ?? nextAny;
  const hrs = nextCatalyst ? (nextCatalyst.at.getTime() - t) / 3600_000 : null;

  const liveTier1 = events.find((e) => isTier1(e) && catalystStatus(e, now) === "live") ?? null;
  const recentTier1 = events
    .filter((e) => isTier1(e) && catalystStatus(e, now) === "completed")
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];

  // Hours the trader would plausibly wait before the next review.
  const waitingHours = hrs != null ? Math.min(hrs, 48) : 0;
  const theta = computeTheta(inputs.dte, inputs.strategy, waitingHours, inputs.symbol);

  /* ── data-quality gates ── */
  if (inputs.quotesStale) missing.push("Option quotes are stale");
  if (inputs.spreadPct != null && inputs.spreadPct > 8) missing.push("Bid/ask spread is excessively wide");
  if (inputs.optionVolume != null && inputs.optionVolume < 50)
    missing.push("Option volume is insufficient for a reliable read");
  if (inputs.dataAgeMs != null && inputs.dataAgeMs > 15 * 60_000)
    missing.push("Underlying data feed is more than 15 minutes old");
  if (!Number.isFinite(inputs.dte)) missing.push("Expiration / DTE not selected");

  const ext = extendedSession(inputs.symbol, now);
  const extendedHours = ext.supported
    ? `${inputs.symbol} has a supported extended session — ${ext.label}. ${
        ext.open ? "That session is open now." : `Next window: ${ext.nextOpen.toLowerCase()}.`
      } ${ext.caveat}`
    : `${inputs.symbol} options quote during the regular session (8:30 AM–3:00 PM CT). ${ext.caveat}`;

  const afterCloseEarnings = future.filter(
    (e) => e.kind === "earnings_mega" && e.at.getTime() - t <= 26 * 3600_000,
  );
  const earningsNames = afterCloseEarnings.map((e) => e.title.replace(/ Earnings$/, ""));
  const overnightRisk =
    afterCloseEarnings.length >= 2
      ? `${earningsNames.join(" and ")} report around the same window. Simultaneous earnings may reinforce or offset one another — their index effects are not additive.${
          ext.supported
            ? " Extended-hours access allows a review as the reaction appears, though overnight spreads may be wider."
            : " A position opened beforehand may gap before it can be adjusted."
        }`
      : afterCloseEarnings.length === 1
        ? `${earningsNames[0]} may move ${inputs.symbol} after the regular close.${
            ext.supported
              ? " The reaction may be reviewed during the supported extended session, with thinner liquidity and wider spreads."
              : " A position opened beforehand may experience an overnight gap before it can be adjusted."
          }`
        : hrs != null && hrs <= 24 && !session.regularHours
          ? ext.supported
            ? "Scheduled catalysts fall outside regular hours, but the supported extended session allows monitoring at reduced liquidity."
            : "Scheduled catalysts fall outside the regular options session, so gap risk cannot be actively managed overnight."
          : "No unusual overnight gap catalysts identified within the next session.";

  const ivRisk =
    hrs != null && hrs <= 24 && isTier1Next(nextCatalyst)
      ? inputs.strategy === "long_premium"
        ? "Long premium carries elevated IV-crush risk into a binary event: implied volatility often falls sharply once the announcement is known."
        : "Premium is elevated ahead of a binary catalyst, but that increases gap risk. Elevated premium should not be treated as low-risk income."
      : "No elevated event-premium distortion identified in the near term.";

  const liquidity = `${session.liquidityLabel} — ${session.liquidityNote}${
    ext.open ? ` ${ext.label} is open; expect wider spreads than regular hours.` : ""
  }${inputs.spreadPct != null ? ` Observed spread ≈ ${inputs.spreadPct.toFixed(1)}%.` : ""}`;

  /* ── unavailable ── */
  const hardClosed = session.phase === "Closed" && !ext.open;
  if (missing.length > 0 || hardClosed) {
    if (hardClosed) missing.unshift("No supported session is open for the selected product");
    return {
      state: "Timing Assessment Unavailable",
      reason: `A timing read is not available: ${missing[0].toLowerCase()}.`,
      nextReview: ext.supported ? ext.nextOpen : "Next regular session, 8:30 AM–3:00 PM CT",
      theta,
      session,
      score: null,
      scoreLabel: "Unavailable",
      positives,
      negatives,
      missing,
      nextCatalyst,
      hoursToCatalyst: hrs,
      extendedHours,
      overnightRisk,
      ivRisk,
      liquidity,
    };
  }


  /* ── state selection ── */
  let state: TimingState;
  let reason: string;
  let nextReview: string;
  let nextReviewNote: string | undefined;
  let windows: string[] = [];

  const catalystName = nextCatalyst?.title ?? "the next catalyst";

  if (liveTier1) {
    const d = reviewDelayMin(liveTier1);
    state = "Wait for Initial Reaction";
    reason = `${liveTier1.title} is in its release window. Consider allowing spreads, direction, and volatility to stabilize before evaluating an entry.`;
    nextReview = fmtDayClockCT(new Date(liveTier1.at.getTime() + d.min * 60_000), now);
    nextReviewNote = d.note;
    negatives.push("Top-tier catalyst currently live");
  } else if (nextTier1 && hrs != null && hrs <= 1) {
    state = "Avoid Pre-Event Entry";
    const d = reviewDelayMin(nextTier1);
    reason = `Event risk is concentrated at ${fmtClockCT(nextTier1.at)}. Options may carry elevated implied volatility before the announcement and entry risk is elevated.`;
    nextReview = fmtDayClockCT(new Date(nextTier1.at.getTime() + d.min * 60_000), now);
    nextReviewNote = d.note;
    negatives.push("Binary catalyst imminent");
  } else if (nextTier1 && hrs != null && hrs <= 5) {
    state = "Elevated Entry Risk";
    const d = reviewDelayMin(nextTier1);
    reason = `${nextTier1.title} lands at ${fmtClockCT(nextTier1.at)}. Entry risk is elevated into the release, and waiting may provide more information.`;
    nextReview = fmtDayClockCT(new Date(nextTier1.at.getTime() + d.min * 60_000), now);
    nextReviewNote = d.note;
    negatives.push("Top-tier catalyst within hours");
  } else if (nextTier1 && hrs != null && hrs <= 30) {
    const d = reviewDelayMin(nextTier1);
    nextReview = fmtDayClockCT(new Date(nextTier1.at.getTime() + d.min * 60_000), now);
    nextReviewNote = d.note;
    if (inputs.strategy === "long_premium" && inputs.dte <= 6) {
      state = "Theta Risk Increasing";
      reason = `Short-dated long premium may decay if ${inputs.symbol} remains range-bound while the market waits for ${catalystName}. Theta exposure is increasing into a likely quiet pre-event session.`;
    } else if (inputs.strategy === "short_premium") {
      state = "Elevated Entry Risk";
      reason = `Premium is elevated ahead of ${catalystName}, but the binary catalyst increases gap risk. High premium should not be treated as low-risk income.`;
    } else {
      state = "Wait for Confirmation";
      reason = `${nextTier1.title} begins at ${fmtClockCT(nextTier1.at)}. Markets often trade cautiously beforehand, and waiting may provide more information before evaluating an entry.`;
    }
    negatives.push("Top-tier catalyst within the next trading day");
    if (inputs.strategy === "long_premium") negatives.push("IV-crush exposure into the event");
  } else if (recentTier1 && t - recentTier1.at.getTime() <= 6 * 3600_000 && session.regularHours) {
    const laterEarnings = afterCloseEarnings[0];
    if (laterEarnings && ext.supported) {
      state = "Multiple Review Windows";
      reason = `${recentTier1.title} has cleared, and ${earningsNames[0]} reports after the regular close. Two separate windows may be reviewed rather than waiting for tomorrow's open.`;
      windows = [
        `After the ${recentTier1.title} reaction develops during regular hours`,
        `Tonight during ${ext.label} once the earnings reaction appears in index pricing`,
      ];
      nextReview = "Today during regular hours, then tonight after the extended session opens";
      nextReviewNote = ext.caveat;
      positives.push("Major catalyst already passed");
      negatives.push("Overnight spreads may be wider");
    } else {
      state = session.liquidityScore >= 0.9 ? "Favorable Evaluation Window" : "No Clear Timing Advantage";
      reason =
        state === "Favorable Evaluation Window"
          ? `${recentTier1.title} has cleared and liquidity is in a historically cleaner window. Conditions may be more suitable for evaluating an entry.`
          : `${recentTier1.title} has cleared, but the current session window offers no clear mechanical timing advantage.`;
      nextReview = "9:00–11:00 AM CT next session";
      positives.push("Major catalyst already passed");
    }
  } else if (session.regularHours && afterCloseEarnings.length > 0 && ext.supported) {
    state = "Multiple Review Windows";
    reason = `${earningsNames.join(" and ")} report after the regular close. Extended-hours review is available, so evaluation is not limited to tomorrow's regular open.`;
    windows = [
      "During the remaining regular session, before the earnings window",
      `Tonight during ${ext.label} after the reaction begins to appear in index pricing`,
    ];
    nextReview = "Tonight after the supported extended session opens";
    nextReviewNote = ext.caveat;
    negatives.push("Overnight liquidity and spreads less favorable");
  } else if (!session.regularHours) {
    if (ext.open) {
      state = "Extended-Hours Only";
      reason = `${ext.label} is open, so ${inputs.symbol} may be evaluated now. Overnight liquidity may be thinner and bid/ask spreads wider, so conditions are tradable rather than favorable.`;
      nextReview = afterCloseEarnings.length
        ? "After the overnight session opens and initial price discovery develops"
        : "During the overnight session once price discovery develops, then at the regular open";
      nextReviewNote = ext.caveat;
      negatives.push("Thinner overnight liquidity", "Wider extended-hours spreads");
    } else if (ext.supported) {
      state = "Extended-Hours Only";
      reason = `The regular session is closed, but ${inputs.symbol} has a supported extended session. ${ext.nextOpen}.`;
      nextReview = ext.nextOpen;
      nextReviewNote = ext.caveat;
      negatives.push("Extended session not yet open");
    } else {
      state = "Underlying Moving — Options Session Closed";
      reason = `${inputs.symbol} options quote during the regular session. Shares and index futures may still react outside those hours.`;
      nextReview = "Next regular session, 9:00–11:00 AM CT";
      nextReviewNote = "Liquidity may improve once the regular session has settled.";
      negatives.push("Outside this product's supported trading hours");
    }

  } else if (inputs.dte <= 1) {
    state = "Theta Risk Increasing";
    reason = `0–1 DTE contracts carry extreme theta and gamma sensitivity. No period today should be treated as low risk, and premium may erode quickly during quiet stretches.`;
    nextReview = session.phase === "Midday" ? "Today after 2:00 PM CT" : "Reassess each 30-minute block";
    negatives.push("0–1 DTE gamma and theta risk");
  } else if (session.liquidityScore >= 0.9) {
    state = "Favorable Evaluation Window";
    reason =
      "Opening imbalances have settled, liquidity is active, and no top-tier catalyst is imminent. Historically a cleaner window for evaluating an entry.";
    nextReview = "Reassess before 11:00 AM CT";
    positives.push("Strong session liquidity", "No imminent catalyst");
  } else if (session.phase === "Opening") {
    state = "Elevated Entry Risk";
    reason =
      "Volatility and bid/ask spreads may be elevated immediately after the open. Waiting for the opening imbalance to settle may provide more information.";
    nextReview = "Today after 9:00 AM CT";
    negatives.push("Opening spread and volatility");
  } else if (session.phase === "Midday" && inputs.strategy === "long_premium" && inputs.dte <= 6) {
    state = "Theta Risk Increasing";
    reason = `Midday volume often declines. Short-dated long premium may decay while ${inputs.symbol} trades range-bound.`;
    nextReview = "Today after 2:00 PM CT";
    nextReviewNote = "Closing-hour flows historically restore activity.";
    negatives.push("Midday liquidity lull", "High theta exposure");
  } else {
    state = "No Clear Timing Advantage";
    reason =
      "No dominant catalyst, liquidity, or decay factor stands out right now. Market mechanics offer no particular timing edge for evaluating an entry.";
    nextReview = "9:00–11:00 AM CT";
  }

  /* ── timing quality score (mechanics only, never directional) ── */
  let score = 50;
  score += (session.liquidityScore - 0.5) * 50; // ±25
  if (hrs != null) {
    if (hrs <= 1) score -= 30;
    else if (hrs <= 5) score -= 18;
    else if (hrs <= 30) score -= 10;
    else score += 5;
  } else {
    score += 5;
  }
  if (recentTier1 && t - recentTier1.at.getTime() <= 6 * 3600_000) score += 8;
  score -= theta.drag * (inputs.strategy === "long_premium" ? 22 : 12);
  if (inputs.dte <= 1) score -= 10;
  if (inputs.spreadPct != null) score += inputs.spreadPct <= 1.5 ? 6 : inputs.spreadPct <= 4 ? 0 : -10;
  // Outside regular hours: a supported extended session softens, but never
  // removes, the mechanical penalty for thinner liquidity and wider spreads.
  if (!session.regularHours) score -= ext.open ? 12 : 20;
  score = Math.max(0, Math.min(100, Math.round(score)));

  if (session.liquidityScore >= 0.9) positives.push("Tight, active regular-hours liquidity");
  if (inputs.dte >= 7) positives.push("Sufficient DTE to reduce decay urgency");
  if (ext.open && !session.regularHours) positives.push(`${ext.label} available`);
  if (theta.band === "High" || theta.band === "Extreme") negatives.push(`Theta ${theta.band.toLowerCase()}`);
  if (!session.regularHours)
    negatives.push(
      ext.open ? "Thinner overnight liquidity and wider spreads" : "Overnight adjustment limitations",
    );

  // A "Favorable" label must never survive weak mechanics.
  if (state === "Favorable Evaluation Window" && score < 60) state = "No Clear Timing Advantage";

  return {
    state,
    reason,
    windows,
    nextReview,
    nextReviewNote,
    theta,
    session,
    score,
    scoreLabel: scoreLabelFor(score),
    positives: [...new Set(positives)].slice(0, 4),
    negatives: [...new Set(negatives)].slice(0, 4),
    missing,
    nextCatalyst,
    hoursToCatalyst: hrs,
    extendedHours,
    overnightRisk,
    ivRisk,
    liquidity,
  };

}

function isTier1Next(c: Catalyst | null): boolean {
  return !!c && isTier1(c);
}

/** "in 4h 12m" / "in 26m" */
export function untilLabel(at: Date, now: Date = new Date()): string {
  const ms = at.getTime() - now.getTime();
  if (ms <= 0) return "now";
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `in ${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `in ${h}h ${m % 60}m`;
  return `in ${Math.floor(h / 24)}d ${h % 24}h`;
}
