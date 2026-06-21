// Outcome Validation Engine (v2.8.0)
// Randomly samples setup_outcomes rows and re-derives win/loss, target-hit,
// regime, and grade from the stored OHLC/wall fields. Flags rows where the
// stored classification doesn't match the re-derivation.
//
// Server-only. Read-only.

import { createServerFn } from "@tanstack/react-start";

export type OutcomeAuditCheck = {
  id: string;
  date: string | null;
  field: "win" | "target_hit" | "regime" | "grade";
  stored: string | number | boolean | null;
  rederived: string | number | boolean | null;
  pass: boolean;
};

export type OutcomeAuditResult = {
  ticker: string;
  totalOutcomes: number;
  sampleSize: number;
  passRate: number;       // 0..100
  passCount: number;
  failCount: number;
  bySuspicion: { rule: string; flaggedCount: number; example?: string }[];
  failingChecks: OutcomeAuditCheck[];
  generatedAt: string;
};

export const auditOutcomes = createServerFn({ method: "POST" })
  .inputValidator((data: { ticker?: string; sampleSize?: number } | undefined) => ({
    ticker: data?.ticker ?? "SPY",
    sampleSize: Math.max(5, Math.min(100, data?.sampleSize ?? 30)),
  }))
  .handler(async ({ data }): Promise<OutcomeAuditResult> => {
    const { createClient } = await import("@supabase/supabase-js");
    const supabase = createClient(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_PUBLISHABLE_KEY!,
      { auth: { storage: undefined, persistSession: false, autoRefreshToken: false } },
    );

    const { data: total } = await supabase
      .from("setup_outcomes")
      .select("id", { count: "exact", head: true })
      .eq("ticker", data.ticker);
    const totalOutcomes = (total as any)?.length ?? 0;

    const { data: rows, error } = await supabase
      .from("setup_outcomes")
      .select("*")
      .eq("ticker", data.ticker)
      .order("trade_date", { ascending: false })
      .limit(500);
    if (error) throw error;

    const all = rows ?? [];
    // Reservoir sample
    const shuffled = [...all].sort(() => Math.random() - 0.5).slice(0, data.sampleSize);

    const checks: OutcomeAuditCheck[] = [];
    let passCount = 0;
    let failCount = 0;
    const bySuspicion = new Map<string, { count: number; example?: string }>();
    const bump = (rule: string, example?: string) => {
      const cur = bySuspicion.get(rule) ?? { count: 0 };
      cur.count++;
      if (!cur.example && example) cur.example = example;
      bySuspicion.set(rule, cur);
    };

    for (const r of shuffled as any[]) {
      // ---- Re-derive win/loss from OHLC if available ----
      if (typeof r.high === "number" && typeof r.low === "number" && typeof r.open === "number" && typeof r.close === "number" && r.bias) {
        const moveUp = r.high - r.open;
        const moveDown = r.open - r.low;
        const rederived = r.bias === "BULLISH"
          ? (r.close > r.open || moveUp > moveDown ? "WIN" : "LOSS")
          : r.bias === "BEARISH"
            ? (r.close < r.open || moveDown > moveUp ? "WIN" : "LOSS")
            : (r.win_loss ?? null);
        const stored = r.win_loss ?? null;
        const pass = !stored || !rederived || stored === rederived;
        checks.push({ id: r.id, date: r.trade_date, field: "win", stored, rederived, pass });
        if (pass) passCount++; else { failCount++; bump("win_loss mismatch", r.trade_date); }
      }

      // ---- Target-hit logic ----
      if (typeof r.target === "number" && typeof r.high === "number" && typeof r.low === "number" && r.bias) {
        const hit = r.bias === "BULLISH" ? r.high >= r.target : r.low <= r.target;
        const stored = r.target_hit ?? null;
        const pass = stored === null || stored === hit;
        checks.push({ id: r.id, date: r.trade_date, field: "target_hit", stored, rederived: hit, pass });
        if (pass) passCount++; else { failCount++; bump("target_hit mismatch", r.trade_date); }
      }

      // ---- Regime sanity (label exists & belongs to known set) ----
      if (r.regime) {
        const known = ["TrendUp", "TrendDown", "Range", "Mixed", "GammaPinning", "Breakout"];
        const pass = known.some((k) => String(r.regime).toLowerCase().includes(k.toLowerCase()));
        checks.push({ id: r.id, date: r.trade_date, field: "regime", stored: r.regime, rederived: pass ? r.regime : "unknown-regime-label", pass });
        if (pass) passCount++; else { failCount++; bump("unknown regime label", r.trade_date); }
      }

      // ---- Grade sanity ----
      if (r.grade) {
        const pass = ["A", "B", "C", "D", "F"].includes(String(r.grade).toUpperCase());
        checks.push({ id: r.id, date: r.trade_date, field: "grade", stored: r.grade, rederived: pass ? r.grade : "invalid", pass });
        if (pass) passCount++; else { failCount++; bump("invalid grade", r.trade_date); }
      }
    }

    // Detect suspiciously high win rates (>85%) on small samples
    const wins = all.filter((r: any) => r.win_loss === "WIN").length;
    const winPct = all.length ? (wins / all.length) * 100 : 0;
    if (winPct > 85 && all.length > 0) {
      bump(`suspiciously high overall win rate (${winPct.toFixed(0)}%)`, undefined);
    }

    const totalChecks = passCount + failCount;
    const passRate = totalChecks > 0 ? Math.round((passCount / totalChecks) * 100) : 100;

    return {
      ticker: data.ticker,
      totalOutcomes: all.length,
      sampleSize: shuffled.length,
      passRate,
      passCount,
      failCount,
      bySuspicion: Array.from(bySuspicion.entries()).map(([rule, v]) => ({ rule, flaggedCount: v.count, example: v.example })),
      failingChecks: checks.filter((c) => !c.pass).slice(0, 20),
      generatedAt: new Date().toISOString(),
    };
  });
