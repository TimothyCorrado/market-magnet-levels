// Confluence Engine — finds strike levels where SPX and SPY structure overlap.
// SPX → SPY equivalent via ratio (SPX / SPY).

export type LabeledLevel = {
  strike: number;        // SPY-scale strike
  symbol: "SPX" | "SPY";
  label: string;         // "Gamma Wall" | "Call Wall" | etc
};

export type ConfluenceZone = {
  level: number;            // SPY-scale level (avg of contributors)
  contributors: LabeledLevel[];
  spread: number;           // max - min strike inside the zone (SPY points)
  spreadPct: number;        // spread / level
  strength: "HIGH" | "MED" | "LOW";
  hasBothSymbols: boolean;
};

/**
 * Point-based strength (SPY scale):
 *   spread ≤ 0.50 pt AND both symbols present → HIGH
 *   spread ≤ 1.00 pt AND both symbols present → MED
 *   otherwise → LOW (single-side cluster)
 */
function classifyStrength(spread: number, hasBoth: boolean): ConfluenceZone["strength"] {
  if (hasBoth && spread <= 0.5) return "HIGH";
  if (hasBoth && spread <= 1.0) return "MED";
  return "LOW";
}

/**
 * Cluster nearby levels (within tolerancePct) into zones.
 * Default tolerance 0.15% ≈ ~1pt on SPY around 650.
 */
export function buildConfluence(
  levels: LabeledLevel[],
  tolerancePct = 0.0015,
): ConfluenceZone[] {
  const clean = levels
    .filter((l) => isFinite(l.strike) && l.strike > 0)
    .sort((a, b) => a.strike - b.strike);
  if (!clean.length) return [];

  const zones: ConfluenceZone[] = [];
  let bucket: LabeledLevel[] = [];

  const flush = () => {
    if (!bucket.length) return;
    const strikes = bucket.map((b) => b.strike);
    const min = Math.min(...strikes);
    const max = Math.max(...strikes);
    const avg = strikes.reduce((a, x) => a + x, 0) / strikes.length;
    const spread = max - min;
    const spreadPct = spread / avg;
    const symbols = new Set(bucket.map((b) => b.symbol));
    const hasBoth = symbols.has("SPX") && symbols.has("SPY");
    let strength: ConfluenceZone["strength"] = "LOW";
    if (hasBoth && bucket.length >= 3) strength = "HIGH";
    else if (hasBoth) strength = "MED";
    else if (bucket.length >= 3) strength = "MED";
    zones.push({
      level: +avg.toFixed(2),
      contributors: bucket.slice(),
      spread: +spread.toFixed(2),
      spreadPct,
      strength,
      hasBothSymbols: hasBoth,
    });
    bucket = [];
  };

  for (const l of clean) {
    if (!bucket.length) {
      bucket.push(l);
      continue;
    }
    const ref = bucket[bucket.length - 1];
    if (Math.abs(l.strike - ref.strike) / l.strike <= tolerancePct) {
      bucket.push(l);
    } else {
      flush();
      bucket.push(l);
    }
  }
  flush();

  // Only keep multi-contributor zones (true confluence).
  return zones
    .filter((z) => z.contributors.length >= 2)
    .sort((a, b) => {
      const order = { HIGH: 0, MED: 1, LOW: 2 } as const;
      return order[a.strength] - order[b.strength];
    });
}

export function strengthTone(s: ConfluenceZone["strength"]) {
  if (s === "HIGH") return "border-emerald-500/50 bg-emerald-500/15 text-emerald-200";
  if (s === "MED") return "border-amber-500/40 bg-amber-500/10 text-amber-200";
  return "border-border bg-secondary text-muted-foreground";
}
