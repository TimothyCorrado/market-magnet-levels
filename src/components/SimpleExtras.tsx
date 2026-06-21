import { useEffect, useState } from "react";

type TCCState = any;

/** Polls window.__marketWallsTCC (set by TradeCommandCenter useEffect). */
function useTcc(): TCCState | null {
  const [tcc, setTcc] = useState<TCCState | null>(
    typeof window !== "undefined" ? (window as any).__marketWallsTCC ?? null : null,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const id = setInterval(() => {
      const t = (window as any).__marketWallsTCC;
      if (t) setTcc(t);
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return tcc;
}

export function MarketSummaryCard() {
  const tcc = useTcc();
  if (!tcc) return null;
  const fc = tcc.futuresConfirmation;
  const wa = tcc.wallAgreement;
  const hist = tcc.history;
  const attr = tcc.attribution;
  const rows: Array<{ label: string; value: string; tone?: string }> = [
    { label: "Bias", value: `${tcc.bias} (${tcc.directional}/100)` },
    { label: "Confidence", value: `${tcc.confidence}%${attr?.confidenceCap != null ? ` (cap ${attr.confidenceCap}%)` : ""}` },
    { label: "Trust Score", value: attr ? `${attr.trustScore}% (${attr.trustLabel})` : "—" },
    { label: "Regime", value: tcc.regime ?? "—" },
    {
      label: "Expected Range",
      value:
        tcc.rangeLow != null && tcc.rangeHigh != null
          ? `${tcc.rangeLow.toFixed(2)} → ${tcc.rangeHigh.toFixed(2)} (EM ±${tcc.em?.toFixed(2) ?? "—"})`
          : "—",
    },
    { label: "Primary Support", value: tcc.primarySupport != null ? String(tcc.primarySupport) : "—" },
    { label: "Primary Resistance", value: tcc.primaryResistance != null ? String(tcc.primaryResistance) : "—" },
    {
      label: "Wall Agreement",
      value: wa ? `${wa.agreementScore}/10 (${wa.agreementLabel})` : "—",
    },
    {
      label: "ES Futures",
      value: fc?.available
        ? `${fc.state} ${fc.score >= 0 ? "+" : ""}${fc.score} · ${fc.overnightPct >= 0 ? "+" : ""}${fc.overnightPct?.toFixed(2)}%`
        : "unavailable",
    },
    {
      label: "Historical Setup",
      value: hist
        ? `${hist.matches} match${hist.matches === 1 ? "" : "es"} · win ${hist.winRate ?? "—"}% · ${hist.quality}`
        : "—",
    },
  ];

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold tracking-tight">📋 MARKET SUMMARY</h2>
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {tcc.ticker} · {tcc.expiration}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((r) => (
          <div key={r.label} className="rounded border border-border/60 bg-background/50 px-2 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              {r.label}
            </div>
            <div className="text-sm font-mono font-semibold">{r.value}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function WhyThisPlanCard() {
  const tcc = useTcc();
  if (!tcc) return null;
  const attr = tcc.attribution;
  // Prefer the attribution engine's curated bias reasons + top contributors —
  // they are the single source of truth for "why this plan".
  const reasons: string[] = [];
  if (attr) {
    for (const r of attr.biasReasons.slice(0, 3)) reasons.push(`✓ ${r}`);
    for (const c of attr.topPositives.slice(0, 2)) reasons.push(`✓ ${c.label} +${c.points} — ${c.detail}`);
    for (const c of attr.topNegatives.slice(0, 2)) reasons.push(`⚠ ${c.label} ${c.points} — ${c.detail}`);
  } else {
    if (tcc.wallAgreement?.primaryResistance)
      reasons.push(`Resistance cluster at $${tcc.wallAgreement.primaryResistance.strike.toFixed(2)}`);
    if (tcc.wallAgreement?.primarySupport)
      reasons.push(`Support cluster at $${tcc.wallAgreement.primarySupport.strike.toFixed(2)}`);
  }
  if (!reasons.length) return null;

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="mb-2 text-sm font-bold tracking-tight">💡 WHY THIS PLAN?</h3>
      <ul className="space-y-1.5 text-xs">
        {reasons.slice(0, 5).map((r, i) => (
          <li key={i} className="flex gap-2">
            <span className="text-primary">•</span>
            <span className="text-foreground">{r}</span>
          </li>
        ))}
      </ul>
      {attr && (
        <div className="mt-2 text-[10px] text-muted-foreground">
          Confidence {attr.finalConfidence}% · Trust {attr.trustScore}% ({attr.trustLabel}).{" "}
          {attr.confidenceCapReason ?? attr.trustReason}
        </div>
      )}
    </section>
  );
}

export function DataQualityWarning() {
  const tcc = useTcc();
  if (!tcc) return null;
  const warnings: string[] = [];
  const hist = tcc.history;
  const fc = tcc.futuresConfirmation;

  if (hist && hist.matches < 5) {
    warnings.push(`Historical sample is small (${hist.matches} match${hist.matches === 1 ? "" : "es"}) — historical win-rate is unreliable.`);
  }
  if (fc && !fc.available) {
    warnings.push(`ES futures data unavailable${fc.errorReason ? ` (${fc.errorReason})` : ""} — futures confirmation disabled.`);
  } else if (fc?.reliability === "Low") {
    warnings.push(`ES data is stale (${fc.ageSeconds ? Math.round(fc.ageSeconds / 60) + " min" : "old"}) — futures confirmation may be unreliable.`);
  }
  if (tcc.ticker === "^SPX" || tcc.ticker === "SPX") {
    warnings.push("SPX OI uses a premium-depth proxy (Yahoo does not publish SPX OI).");
  }
  if (tcc.magnetIntegrity && !tcc.magnetIntegrity.pass) {
    warnings.push(tcc.magnetIntegrity.flag ?? `Magnet integrity: ${tcc.magnetIntegrity.failReasons.join(", ")}`);
  }
  if (tcc.history && tcc.history.matches === 0) {
    warnings.push("Historical Match Engine returned 0 — fingerprint outside any historical cluster.");
  }

  if (!warnings.length) return null;
  // Show only the most important warning.
  const top = warnings[0];

  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-500">
      <span className="font-semibold">⚠ Data Quality:</span> {top}
      {warnings.length > 1 && (
        <span className="ml-1 text-[10px] text-amber-500/70">
          (+{warnings.length - 1} more — see AI Review)
        </span>
      )}
    </div>
  );
}

export function ViewModeToggle({
  mode,
  setMode,
}: {
  mode: "simple" | "advanced";
  setMode: (m: "simple" | "advanced") => void;
}) {
  return (
    <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
      <button
        onClick={() => setMode("simple")}
        className={`rounded px-2.5 py-1 font-medium transition ${
          mode === "simple"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Simple
      </button>
      <button
        onClick={() => setMode("advanced")}
        className={`rounded px-2.5 py-1 font-medium transition ${
          mode === "advanced"
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        Advanced
      </button>
    </div>
  );
}
