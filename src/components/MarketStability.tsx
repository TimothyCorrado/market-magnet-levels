// 📊 Market Stability (VIX) — volatility environment, not direction.
// Compact institutional-style card: environment, stability score, scalping
// conditions, expected movement, surprise risk, SPY/VIX and positioning
// confirmation.

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchVixStats, type VixStats } from "@/lib/vix.functions";
import { useFuturesQuote } from "@/lib/useFuturesQuote";
import { fmtCTFull, fmtCTTime } from "@/lib/format-ct";
import { computeCatalystRisk, verifiedToCatalysts } from "@/lib/market-catalysts";
import { getEconomicCalendar } from "@/lib/econ-calendar.functions";
import type { BiasClassification } from "@/lib/market-bias";
import {
  ENV_META,
  SCALP_META,
  SURPRISE_META,
  classifyEnvironment,
  classifyScalping,
  computeSurpriseRisk,
  ctMinutesSinceOpen,
  expectedMovement,
  positioningConfirmation,
  spyVixConfirmation,
  stabilityScore,
  stabilitySummary,
} from "@/lib/vix-stability";

type Props = {
  marketOpen?: boolean;
  /** Current positioning bias, used for confirm / weaken only. */
  positioningBias?: BiasClassification | null;
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span className="text-[11px] font-medium text-foreground">{children}</span>
    </div>
  );
}

function scoreTone(score: number): string {
  if (score >= 75) return "bg-emerald-500";
  if (score >= 55) return "bg-amber-500";
  if (score >= 35) return "bg-orange-500";
  return "bg-rose-500";
}

export function MarketStabilityCard({ marketOpen = true, positioningBias = null }: Props) {
  const fn = useServerFn(fetchVixStats);
  const q = useQuery<VixStats>({
    queryKey: ["vix-stats"],
    queryFn: () => fn(),
    refetchInterval: marketOpen ? 60_000 : 300_000,
    staleTime: 45_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });

  const spy = useFuturesQuote("SPY", marketOpen);

  // Time-of-day and catalyst inputs re-evaluated every minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Verified official calendar only — no inferred macro schedule.
  const econ = useQuery({
    queryKey: ["econ-calendar"],
    queryFn: () => getEconomicCalendar(),
    staleTime: 6 * 3600_000,
  });
  const catalystRisk = useMemo(
    () => computeCatalystRisk(verifiedToCatalysts(econ.data?.events ?? []), now).risk,
    [econ.data, now],
  );

  const v = q.data;

  const model = useMemo(() => {
    if (!v) return null;
    const env = classifyEnvironment(v.price);
    const score = stabilityScore({
      vix: v.price,
      changePct: v.changePct,
      avg5: v.avg5,
      avg20: v.avg20,
    });
    const scalp = classifyScalping({
      vix: v.price,
      changePct: v.changePct,
      env,
      catalystRisk,
      minutesSinceOpen: ctMinutesSinceOpen(now),
    });
    const surprise = computeSurpriseRisk({ vix: v.price, catalystRisk });
    return {
      env,
      score,
      scalp,
      surprise,
      movement: expectedMovement(env, v.changePct),
      summary: stabilitySummary({ env, changePct: v.changePct, surprise: surprise.level, score }),
    };
  }, [v, catalystRisk, now]);

  const spyPct = spy.data?.overnightPct ?? null;
  const confirm = v ? spyVixConfirmation(spyPct, v.changePct) : null;
  const posConfirm = v ? positioningConfirmation(positioningBias, v.changePct) : null;

  const up = (v?.changePct ?? 0) > 0;

  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">📊 Market Stability (VIX)</h3>
        <span
          className="text-[10px] text-muted-foreground"
          title={v ? `Updated ${fmtCTFull(v.ts)} · ${v.source}` : undefined}
        >
          {q.isFetching ? "updating…" : v ? fmtCTTime(v.ts) : ""}
        </span>
      </div>

      {q.isLoading && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">Loading volatility data…</p>
      )}
      {!q.isLoading && !v && (
        <p className="mt-1.5 text-[11px] text-amber-500">
          VIX data unavailable right now — volatility environment can't be verified.
        </p>
      )}

      {v && model && (
        <>
          {/* Headline: VIX level + environment badge */}
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <div className="flex items-baseline gap-1.5">
              <span className="text-lg font-semibold tabular-nums text-foreground">
                {v.price.toFixed(2)}
              </span>
              <span
                className={`text-[11px] font-medium tabular-nums ${up ? "text-rose-500" : "text-emerald-500"}`}
              >
                {up ? "▲" : "▼"} {v.changePct > 0 ? "+" : ""}
                {v.changePct.toFixed(2)}%
              </span>
            </div>
            <span
              className={`rounded border px-1.5 py-px text-[10px] font-medium ${ENV_META[model.env].cls}`}
            >
              {ENV_META[model.env].icon} {model.env}
            </span>
          </div>

          {/* Reference levels */}
          <div className="mt-1.5 grid grid-cols-3 gap-2 border-t border-border pt-1.5 text-[10px]">
            <div>
              <div className="text-muted-foreground">Prev Close</div>
              <div className="tabular-nums text-foreground">{v.previousClose.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-muted-foreground">5-Day Avg</div>
              <div className="tabular-nums text-foreground">{v.avg5?.toFixed(2) ?? "—"}</div>
            </div>
            <div>
              <div className="text-muted-foreground">20-Day Avg</div>
              <div className="tabular-nums text-foreground">{v.avg20?.toFixed(2) ?? "—"}</div>
            </div>
          </div>

          {/* Stability score */}
          <div className="mt-2">
            <div className="flex items-baseline justify-between">
              <span className="text-[10px] text-muted-foreground">Stability Score</span>
              <span className="text-[11px] font-semibold tabular-nums text-foreground">
                {model.score}/100
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className={`h-full rounded-full ${scoreTone(model.score)}`}
                style={{ width: `${model.score}%` }}
              />
            </div>
            <div className="mt-0.5 flex justify-between text-[9px] text-muted-foreground">
              <span>panic</span>
              <span>calm</span>
            </div>
          </div>

          {/* Condition rows */}
          <div className="mt-2 space-y-1 border-t border-border pt-1.5">
            <Row label="Scalping Conditions">
              <span className={SCALP_META[model.scalp.level].cls}>
                {SCALP_META[model.scalp.level].icon} {model.scalp.level}
              </span>
              {model.scalp.note && (
                <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                  ({model.scalp.note})
                </span>
              )}
            </Row>
            <Row label="Expected Movement">{model.movement}</Row>
            <Row label="Surprise Risk">
              <span className={SURPRISE_META[model.surprise.level].cls} title={model.surprise.reason}>
                {SURPRISE_META[model.surprise.level].icon} {model.surprise.level}
              </span>
            </Row>
            {confirm && (
              <Row label="SPY / VIX">
                <span className={`rounded border px-1 py-px text-[10px] ${confirm.cls}`}>
                  {confirm.icon} {confirm.label}
                </span>
              </Row>
            )}
            {posConfirm && (
              <Row label="Positioning Confirmation">
                <span
                  className={`rounded border px-1 py-px text-[10px] ${posConfirm.cls}`}
                  title={posConfirm.detail}
                >
                  {posConfirm.strength}
                </span>
              </Row>
            )}
          </div>

          <p className="mt-1.5 border-t border-border pt-1.5 text-[10px] leading-snug text-muted-foreground">
            {model.summary}
          </p>
          {v.price < 16 && (
            <p className="mt-1 text-[10px] leading-snug text-orange-500/90">
              ⚠ Elevated surprise risk: {model.surprise.reason}
            </p>
          )}
        </>
      )}
    </div>
  );
}
