// ⚡ Market Catalysts — compact scheduled-event awareness card.
// Sized to sit alongside the Positioning Bias card without adding scroll.

import { useEffect, useMemo, useState } from "react";
import {
  buildCatalystView,
  countdown,
  fmtCatalystDow,
  fmtCatalystTime,
  impactDot,
  impactStars,
  impactTone,
  RISK_ICON,
  type Catalyst,
  type CatalystRisk,
} from "@/lib/market-catalysts";

function riskTone(r: CatalystRisk): string {
  switch (r) {
    case "Extreme":
      return "border-rose-500/60 bg-rose-500/20 text-rose-200";
    case "Very High":
      return "border-rose-500/40 bg-rose-500/10 text-rose-300";
    case "High":
      return "border-orange-500/40 bg-orange-500/10 text-orange-300";
    case "Moderate":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    default:
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  }
}

function Tooltip({ c }: { c: Catalyst }) {
  return (
    <div className="pointer-events-none absolute left-0 top-full z-30 mt-1 hidden w-64 rounded-md border border-border bg-popover p-2 text-[10px] leading-relaxed text-popover-foreground shadow-lg group-hover:block">
      <div className="text-[11px] font-semibold text-foreground">{c.title}</div>
      <div className="mt-0.5 text-muted-foreground">{c.description}</div>
      <div className="mt-1.5 font-medium text-foreground">Typical Historical Move</div>
      <div className="flex gap-3 text-muted-foreground">
        <span>SPY <span className="text-foreground">{c.spyMove}</span></span>
        <span>QQQ <span className="text-foreground">{c.qqqMove}</span></span>
      </div>
      <div className="mt-1.5 font-medium text-foreground">Primary Assets</div>
      <div className="text-muted-foreground">{c.assets.join(" · ")}</div>
      <div className="mt-1.5 text-[9px] italic text-muted-foreground">
        Historical ranges are educational estimates and not predictions.
      </div>
    </div>
  );
}

function Row({ c, now }: { c: Catalyst; now: Date }) {
  const soon = c.at.getTime() - now.getTime() <= 3600_000;
  return (
    <div
      className={`group relative flex items-center gap-2 rounded px-1.5 py-[3px] text-[11px] hover:bg-secondary/60 ${
        soon ? "bg-amber-500/10 ring-1 ring-amber-500/30" : ""
      }`}
    >
      <span className="shrink-0 text-[10px]">{impactDot(c.impact)}</span>
      <span className="w-[104px] shrink-0 truncate tabular-nums text-muted-foreground">
        {c.afterClose ? "After Close" : fmtCatalystTime(c)}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">{c.title}</span>
      <span className={`hidden shrink-0 text-[9px] sm:inline ${impactTone(c.impact)}`}>
        {impactStars(c.impact)}
      </span>
      <span className="w-[56px] shrink-0 text-right font-bold tabular-nums text-foreground">
        {countdown(c, now)}
      </span>
      <Tooltip c={c} />
    </div>
  );
}

export function MarketCatalystsCard() {
  const [now, setNow] = useState(() => new Date());
  const [showDone, setShowDone] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  const view = useMemo(() => buildCatalystView(now), [now]);

  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">⚡ Market Catalysts</h3>
        <div className="flex items-center gap-1.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground">Catalyst Risk</span>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${riskTone(view.risk)}`}>
            {RISK_ICON[view.risk]} {view.risk}
          </span>
        </div>
      </div>

      <div className="mt-2 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Today</div>
      <div className="mt-0.5">
        {view.todayUpcoming.length === 0 ? (
          <div className="px-1.5 py-1 text-[11px] text-muted-foreground">
            No remaining scheduled catalysts today.
          </div>
        ) : (
          view.todayUpcoming.slice(0, 5).map((c) => <Row key={c.id} c={c} now={now} />)
        )}
      </div>

      {view.todayCompleted.length > 0 && (
        <div className="mt-1">
          <button
            onClick={() => setShowDone((s) => !s)}
            className="px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
          >
            {showDone ? "▾" : "▸"} Completed Today ({view.todayCompleted.length})
          </button>
          {showDone && (
            <div className="mt-0.5 opacity-60">
              {view.todayCompleted.map((c) => (
                <div
                  key={c.id}
                  className="group relative flex items-center gap-2 px-1.5 py-[2px] text-[11px]"
                >
                  <span className="text-[10px]">{impactDot(c.impact)}</span>
                  <span className="w-[104px] shrink-0 truncate tabular-nums text-muted-foreground">
                    {c.afterClose ? "After Close" : fmtCatalystTime(c)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground line-through">{c.title}</span>
                  <Tooltip c={c} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mt-2 border-t border-border pt-1.5 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
        Upcoming
      </div>
      <div className="mt-0.5">
        {view.upcoming.length === 0 ? (
          <div className="px-1.5 py-1 text-[11px] text-muted-foreground">No major events scheduled.</div>
        ) : (
          view.upcoming.map((c) => (
            <div
              key={c.id}
              className="group relative flex items-center gap-2 rounded px-1.5 py-[3px] text-[11px] hover:bg-secondary/60"
            >
              <span className="w-[26px] shrink-0 text-muted-foreground">{fmtCatalystDow(c)}</span>
              <span className="shrink-0 text-[10px]">{impactDot(c.impact)}</span>
              <span className="min-w-0 flex-1 truncate text-foreground">{c.title}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {c.afterClose ? "After Close" : fmtCatalystTime(c)}
              </span>
              <Tooltip c={c} />
            </div>
          ))
        )}
      </div>

      <div className="mt-1.5 text-[9px] text-muted-foreground">
        All times America/Chicago (CT), DST-aware. Schedules are published estimates.
      </div>
    </div>
  );
}
