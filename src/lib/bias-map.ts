/** Presentation-only heuristics over canonical GEX; never used by alerts or wall engines. */
export type BiasLevel = { strike: number; m: number };

export function buildBiasMap(levels: BiasLevel[], active: BiasLevel[], price: number) {
  const all = levels.filter((r) => Number.isFinite(r.strike) && Number.isFinite(r.m)).sort((a, b) => a.strike - b.strike);
  const below = all.filter((r) => r.strike < price).reverse();
  const upper = all.find((r) => r.strike > price) ?? null;
  const lower = below[0] ?? null;
  const betweenNegatives = !!upper && !!lower && upper.m < 0 && lower.m < 0;
  const flankDirection = betweenNegatives && upper && lower
    ? Math.abs(upper.m) > Math.abs(lower.m) ? "down" : Math.abs(upper.m) < Math.abs(lower.m) ? "up" : "balanced"
    : null;

  // Compare significant bear levels, including the nearest overhead bear.
  // Smaller intervening levels stay in the navigation ladder, not the exhaustion comparison.
  const significant = [...active].sort((a, b) => b.strike - a.strike);
  const overhead = significant.filter((r) => r.strike >= price).slice(-1)[0];
  const stack = [...(overhead?.m != null && overhead.m < 0 ? [overhead] : []), ...significant.filter((r) => r.strike < price)];
  let primary: BiasLevel | null = null;
  let reason: "positive" | "drop" | null = null;
  let previous: BiasLevel | null = null;
  for (const level of stack) {
    if (level.m > 0) { primary = level; reason = "positive"; break; }
    if (level.m < 0 && previous && Math.abs(level.m) < Math.abs(previous.m) * 0.7) {
      primary = level; reason = "drop"; break;
    }
    if (level.m < 0) previous = level;
  }
  if (!primary) {
    primary = below.find((r) => r.m > 0) ?? null;
    if (primary) reason = "positive";
  }
  const breakLevel = primary ?? lower;
  const next = breakLevel ? all.filter((r) => r.strike < breakLevel.strike).reverse().slice(0, 2) : [];
  const pulls = all.map((r) => ({ ...r, distance: Math.abs(r.strike - price), pull: r.m / (Math.abs(r.strike - price) + 0.5) }));
  const totalPull = pulls.reduce((s, r) => s + r.pull, 0);
  const weight = pulls.reduce((s, r) => s + Math.abs(r.pull), 0);
  const gravityPrice = weight > 0 ? pulls.reduce((s, r) => s + r.strike * Math.abs(r.pull), 0) / weight : null;
  const topPulls = pulls.filter((r) => r.pull !== 0).sort((a, b) => Math.abs(b.pull) - Math.abs(a.pull)).slice(0, 3);
  return { all, below, upper, lower, betweenNegatives, flankDirection, primary, reason, breakLevel, next, totalPull, gravityPrice, topPulls };
}

export function gravityAlignment(price: number, gravity: number | null, vwap: number | null) {
  if (gravity == null || vwap == null || !Number.isFinite(vwap)) return "unavailable";
  const g = Math.sign(gravity - price), v = Math.sign(vwap - price);
  return g === 0 || v === 0 ? "at anchor" : g !== v ? "opposed" : "aligned";
}