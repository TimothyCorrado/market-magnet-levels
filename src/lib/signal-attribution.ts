/**
 * Signal Attribution Engine v1
 *
 * Replaces black-box confidence / trade-quality scoring with itemised
 * contributors. Every score must explain itself: what added points, what
 * subtracted points, what capped the final number, and how trustworthy the
 * underlying data is.
 *
 * Pure function — no React, no fetches. Takes the data the TCC already has
 * and returns a structured breakdown the UI and AI Review render verbatim.
 */
import type { Confirmation } from "@/lib/confirmation-engine";
import type { WallAgreementResult } from "@/lib/wall-agreement";
import type { HistoricalSetupMatches } from "@/lib/historical-setup.functions";

export type AttributionItem = {
  /** Short label shown in the UI ("Wall Agreement", "Low ES Reliability"). */
  label: string;
  /** Signed point contribution. */
  points: number;
  /** Category for grouping / colouring in UI. */
  kind: "positive" | "negative" | "neutral" | "penalty";
  /** Long-form reason explaining where the points came from. */
  detail: string;
};

export type SignalAttribution = {
  baseConfidence: number;
  baseTradeQuality: number;
  finalConfidence: number;
  finalTradeQuality: number;
  /** Cap applied due to insufficient historical sample (null = no cap). */
  confidenceCap: number | null;
  confidenceCapReason: string | null;
  confidenceContributors: AttributionItem[];
  tradeQualityContributors: AttributionItem[];
  /** Subset of confidence contributors that are pure data-quality penalties. */
  reliabilityPenalties: AttributionItem[];
  /** Top 3 positive / negative contributors, sorted by magnitude. */
  topPositives: AttributionItem[];
  topNegatives: AttributionItem[];
  /** Bias attribution — bullet list explaining why the bias landed where it did. */
  biasReasons: string[];
  /** 0-100 trust in the DATA (not in the setup). */
  trustScore: number;
  trustReason: string;
  trustLabel: "Low" | "Moderate" | "High";
};

export type AttributionInputs = {
  bias: "Bullish" | "Bearish" | "Neutral";
  baseConfidence: number;
  baseTradeQuality: number;
  futures: Confirmation | null;
  wallAgreement: WallAgreementResult | null;
  history: HistoricalSetupMatches | null;
  spxConfirmAvailable: boolean;
  spxStrong: boolean;
  ticker: string;
  /** Snapshot coverage % for today (0-100), null if unknown. */
  snapshotCoveragePct: number | null;
  /** Price vs key levels — used to explain bias. */
  price: number;
  gammaWall: number | null;
  callWall: number | null;
  putWall: number | null;
  magnet: number | null;
  magnetQuality: "High" | "Medium" | "Low" | "None";
};

function confidenceCapFor(historyMatches: number | null): { cap: number | null; reason: string | null } {
  if (historyMatches == null) return { cap: 75, reason: "No historical matches loaded — confidence capped at 75%." };
  if (historyMatches < 20) {
    return {
      cap: 75,
      reason: `Only ${historyMatches} historical match${historyMatches === 1 ? "" : "es"} (<20) — confidence capped at 75% to prevent false certainty.`,
    };
  }
  if (historyMatches < 50) {
    return {
      cap: 85,
      reason: `${historyMatches} historical matches (<50) — confidence capped at 85% until sample grows.`,
    };
  }
  if (historyMatches < 100) {
    return {
      cap: 95,
      reason: `${historyMatches} historical matches (<100) — confidence capped at 95%.`,
    };
  }
  return { cap: null, reason: null };
}

export function computeSignalAttribution(i: AttributionInputs): SignalAttribution {
  const confContribs: AttributionItem[] = [];
  const tqContribs: AttributionItem[] = [];

  // Base scores recorded as the starting point.
  confContribs.push({
    label: "Base Setup Score",
    points: i.baseConfidence,
    kind: "neutral",
    detail: `Base confidence ${i.baseConfidence}% from magnet quality, regime, and live grades.`,
  });
  tqContribs.push({
    label: "Base Setup Score",
    points: i.baseTradeQuality,
    kind: "neutral",
    detail: `Base trade quality ${i.baseTradeQuality}/100 from grade strength + SPX alignment + magnet.`,
  });

  // ── Wall Agreement ────────────────────────────────────────────────────────
  if (i.wallAgreement && i.wallAgreement.contributorCount >= 3) {
    const wa = i.wallAgreement;
    if (wa.confidenceImpact !== 0) {
      confContribs.push({
        label: "Wall Agreement",
        points: wa.confidenceImpact,
        kind: wa.confidenceImpact >= 0 ? "positive" : "negative",
        detail: `Agreement Score ${wa.agreementScore}/10 (${wa.agreementLabel}) across ${wa.contributorCount} contributors.`,
      });
    }
    if (wa.tradeQualityImpact !== 0) {
      tqContribs.push({
        label: "Wall Agreement",
        points: wa.tradeQualityImpact,
        kind: wa.tradeQualityImpact >= 0 ? "positive" : "negative",
        detail: `${wa.agreementLabel} institutional clustering at ${wa.clusters[0]?.strike ?? "—"}.`,
      });
    }
  }

  // ── SPX Confirmation ─────────────────────────────────────────────────────
  if (i.spxConfirmAvailable) {
    const pts = i.spxStrong ? 5 : 3;
    confContribs.push({
      label: "SPX Confirmation",
      points: pts,
      kind: "positive",
      detail: i.spxStrong
        ? "Strong SPX wall confirmation aligned with SPY walls."
        : "SPX walls available and confirm SPY positioning.",
    });
    tqContribs.push({
      label: "SPX Confirmation",
      points: i.spxStrong ? 4 : 2,
      kind: "positive",
      detail: "SPX institutional confirmation present.",
    });
  } else {
    confContribs.push({
      label: "No SPX Confirmation",
      points: -2,
      kind: "negative",
      detail: "SPX wall data unavailable — single-source positioning only.",
    });
  }

  // ── ES Futures ───────────────────────────────────────────────────────────
  if (i.futures && i.futures.available) {
    const f = i.futures;
    if (f.confidenceImpact !== 0) {
      confContribs.push({
        label: "ES Futures",
        points: f.confidenceImpact,
        kind: f.confidenceImpact >= 0 ? "positive" : "negative",
        detail: `${f.state} ES (${(f.overnightPct ?? 0) >= 0 ? "+" : ""}${(f.overnightPct ?? 0).toFixed(2)}% overnight) — ${f.biasImpact.toLowerCase()}.`,
      });
    }
    if (f.tradeQualityImpact !== 0) {
      tqContribs.push({
        label: "ES Futures",
        points: f.tradeQualityImpact,
        kind: f.tradeQualityImpact >= 0 ? "positive" : "negative",
        detail: `Futures alignment ${f.biasImpact.toLowerCase()}.`,
      });
    }
  }

  // ── Historical Analytics (Match Engine v2) ───────────────────────────────
  // Credit historical signal when matches >= 10 — the cascade now ensures we
  // almost always have a meaningful sample, even if it had to widen to
  // Bias/Regime tiers.
  if (i.history && i.history.matches >= 10) {
    const adj = i.history.confidenceAdjustment;
    const tierLabel = i.history.matchTier;
    const detail = `${i.history.matches} matches (${tierLabel}) · ${i.history.verdict} (win rate ${i.history.winRate ?? "—"}%, avg move ${i.history.avgMovePct != null ? i.history.avgMovePct.toFixed(2) + "%" : "—"}).`;
    if (adj !== 0) {
      confContribs.push({
        label: "Historical Analytics",
        points: adj,
        kind: adj >= 0 ? "positive" : "negative",
        detail,
      });
      const tqAdj = Math.round(adj * 0.5);
      if (tqAdj !== 0) {
        tqContribs.push({
          label: "Historical Verdict",
          points: tqAdj,
          kind: tqAdj >= 0 ? "positive" : "negative",
          detail: `Historical sample (${tierLabel}, ${i.history.matches}) ${adj > 0 ? "supports" : "warns against"} this setup.`,
        });
      }
    } else {
      confContribs.push({
        label: "Historical Analytics",
        points: 0,
        kind: "neutral",
        detail,
      });
    }
  } else {
    tqContribs.push({
      label: "Limited Outcome Database",
      points: -3,
      kind: "negative",
      detail: i.history
        ? `Only ${i.history.matches} historical match${i.history.matches === 1 ? "" : "es"} (need ≥10) — sample insufficient to credit historical performance.`
        : "Historical analytics not loaded — sample insufficient.",
    });
  }

  // ── Reliability Penalties ────────────────────────────────────────────────
  const penalties: AttributionItem[] = [];

  // Only penalise truly tiny samples now that the cascade fills mid-range gaps.
  if (i.history && i.history.matches < 5) {
    const p: AttributionItem = {
      label: "Tiny Historical Sample",
      points: -5,
      kind: "penalty",
      detail: `Historical matches < 5 (${i.history.matches}) — no statistically usable history even after widening to ${i.history.matchTier}.`,
    };
    penalties.push(p);
    confContribs.push(p);
  }

  if (i.snapshotCoveragePct != null && i.snapshotCoveragePct < 50) {
    const p: AttributionItem = {
      label: "Low Snapshot Coverage",
      points: -5,
      kind: "penalty",
      detail: `Today's snapshot coverage is ${i.snapshotCoveragePct.toFixed(0)}% (<50%) — recent walls may be stale.`,
    };
    penalties.push(p);
    confContribs.push(p);
  }

  if (i.futures && i.futures.available && i.futures.reliability === "Low") {
    const p: AttributionItem = {
      label: "Low ES Reliability",
      points: -3,
      kind: "penalty",
      detail: `ES data is stale (${i.futures.ageSeconds != null ? Math.round(i.futures.ageSeconds / 60) + " min" : "old"}) — futures signal weakened.`,
    };
    penalties.push(p);
    confContribs.push(p);
  } else if (i.futures && !i.futures.available) {
    const p: AttributionItem = {
      label: "No ES Data",
      points: -2,
      kind: "penalty",
      detail: `Futures unavailable${i.futures.errorReason ? ` (${i.futures.errorReason})` : ""} — missing confirmation layer.`,
    };
    penalties.push(p);
    confContribs.push(p);
  }

  if (i.ticker === "^SPX" || i.ticker === "SPX") {
    const p: AttributionItem = {
      label: "SPX Proxy Data",
      points: -2,
      kind: "penalty",
      detail: "SPX OI uses premium-depth proxy (Yahoo does not publish SPX OI).",
    };
    penalties.push(p);
    confContribs.push(p);
  }

  if (i.magnetQuality === "Low" || i.magnetQuality === "None") {
    const p: AttributionItem = {
      label: "Low Magnet Quality",
      points: -3,
      kind: "penalty",
      detail: "Active magnet is far from spot — institutional gravity is weak today.",
    };
    penalties.push(p);
    confContribs.push(p);
  }

  // ── Bias attribution ─────────────────────────────────────────────────────
  const biasReasons: string[] = [];
  const aboveGamma = i.gammaWall != null && i.price > i.gammaWall;
  const belowGamma = i.gammaWall != null && i.price < i.gammaWall;
  const wa = i.wallAgreement;

  if (i.bias === "Bullish") {
    if (aboveGamma) biasReasons.push(`Price ${i.price.toFixed(2)} above Gamma Wall ${i.gammaWall?.toFixed(2)} — dealer gamma supportive.`);
    if (wa?.primarySupport)
      biasReasons.push(`Support cluster holding at ${wa.primarySupport.strike.toFixed(2)} (strength ${wa.primarySupport.strength}/10).`);
    if (i.spxConfirmAvailable) biasReasons.push("SPX confirmation present — institutional flows align bullish.");
    if (i.history && i.history.verdict === "Favorable")
      biasReasons.push(`Historical setup favorable (${i.history.winRate ?? "—"}% win rate).`);
    if (i.futures?.available && i.futures.state === "Bullish")
      biasReasons.push(`ES futures ${(i.futures.overnightPct ?? 0) >= 0 ? "+" : ""}${(i.futures.overnightPct ?? 0).toFixed(2)}% overnight.`);
  } else if (i.bias === "Bearish") {
    if (belowGamma) biasReasons.push(`Price ${i.price.toFixed(2)} below Gamma Wall ${i.gammaWall?.toFixed(2)} — dealer gamma negative.`);
    if (wa?.primaryResistance)
      biasReasons.push(`Resistance cluster above spot at ${wa.primaryResistance.strike.toFixed(2)} (strength ${wa.primaryResistance.strength}/10).`);
    if (i.callWall != null && i.callWall - i.price < (i.price * 0.005))
      biasReasons.push(`SPY Call Wall ${i.callWall.toFixed(2)} nearby — sellers stacked.`);
    if (wa && wa.primaryResistance && (!wa.primarySupport || wa.primaryResistance.strength > wa.primarySupport.strength))
      biasReasons.push("Wall Agreement favors resistance side.");
    if (i.futures?.available && i.futures.state === "Bearish")
      biasReasons.push(`ES futures ${(i.futures.overnightPct ?? 0).toFixed(2)}% overnight.`);
    if (i.history && i.history.verdict === "Unfavorable")
      biasReasons.push(`Historical setup unfavorable (${i.history.lossRate ?? "—"}% loss rate).`);
  } else {
    biasReasons.push("Bull/bear scores within ±10 — no clear directional edge.");
    if (i.magnet != null) biasReasons.push(`Price near magnet ${i.magnet.toFixed(2)} — chop expected.`);
  }
  if (!biasReasons.length) biasReasons.push("Bias derived from base wall positioning only — limited confirmation signals.");

  // ── Aggregate into finals ────────────────────────────────────────────────
  const rawConf = confContribs.reduce((s, c) => s + c.points, 0);
  const rawTq = tqContribs.reduce((s, c) => s + c.points, 0);
  const { cap, reason } = confidenceCapFor(i.history?.matches ?? null);
  const cappedConf = cap != null ? Math.min(rawConf, cap) : rawConf;
  const finalConfidence = Math.max(0, Math.min(100, Math.round(cappedConf)));
  const finalTradeQuality = Math.max(0, Math.min(100, Math.round(rawTq)));

  // ── Trust Score ──────────────────────────────────────────────────────────
  let trust = 100;
  let trustDetails: string[] = [];
  if (i.history == null || i.history.matches < 20) {
    trust -= 25;
    trustDetails.push("limited historical data");
  } else if (i.history.matches < 50) {
    trust -= 10;
    trustDetails.push("moderate historical sample");
  }
  if (i.snapshotCoveragePct != null && i.snapshotCoveragePct < 50) {
    trust -= 15;
    trustDetails.push("low snapshot coverage today");
  } else if (i.snapshotCoveragePct != null && i.snapshotCoveragePct < 80) {
    trust -= 5;
    trustDetails.push("partial snapshot coverage");
  }
  if (i.futures && !i.futures.available) {
    trust -= 10;
    trustDetails.push("no futures data");
  } else if (i.futures?.reliability === "Low") {
    trust -= 8;
    trustDetails.push("stale futures data");
  } else if (i.futures?.reliability === "Medium") {
    trust -= 3;
    trustDetails.push("aging futures data");
  }
  if (!i.spxConfirmAvailable) {
    trust -= 8;
    trustDetails.push("SPX confirmation missing");
  }
  if (i.ticker === "^SPX" || i.ticker === "SPX") {
    trust -= 5;
    trustDetails.push("SPX OI proxy");
  }
  if (i.magnetQuality === "Low" || i.magnetQuality === "None") {
    trust -= 5;
    trustDetails.push("weak magnet quality");
  }
  const trustScore = Math.max(0, Math.min(100, Math.round(trust)));
  const trustLabel: SignalAttribution["trustLabel"] =
    trustScore >= 80 ? "High" : trustScore >= 55 ? "Moderate" : "Low";
  const trustReason = trustDetails.length
    ? `Trust reduced by: ${trustDetails.join(", ")}.`
    : "All data sources fresh and complete.";

  // Sort contributors for top/positive/negative listings (skip base score).
  const ranked = confContribs.filter((c) => c.label !== "Base Setup Score");
  const topPositives = [...ranked].filter((c) => c.points > 0).sort((a, b) => b.points - a.points).slice(0, 3);
  const topNegatives = [...ranked].filter((c) => c.points < 0).sort((a, b) => a.points - b.points).slice(0, 3);

  return {
    baseConfidence: i.baseConfidence,
    baseTradeQuality: i.baseTradeQuality,
    finalConfidence,
    finalTradeQuality,
    confidenceCap: cap,
    confidenceCapReason: reason,
    confidenceContributors: confContribs,
    tradeQualityContributors: tqContribs,
    reliabilityPenalties: penalties,
    topPositives,
    topNegatives,
    biasReasons,
    trustScore,
    trustReason,
    trustLabel,
  };
}
