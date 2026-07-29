// 📰 Market-Moving News — compact "why is the market moving?" card.
// Max 3 verified, high-impact headlines from credible financial / official
// sources. When nothing qualifies, it says so explicitly.

import { useQuery } from "@tanstack/react-query";
import { getMarketNews } from "@/lib/news.functions";
import type { Confidence, Pressure } from "@/lib/news.functions";
import { fmtCTTime, fmtCTFull } from "@/lib/format-ct";

const FIFTEEN_MIN = 15 * 60_000;

const PRESSURE_META: Record<Pressure, { icon: string; label: string; cls: string }> = {
  bullish: { icon: "🟢", label: "Bullish Pressure", cls: "text-emerald-500 border-emerald-500/30 bg-emerald-500/10" },
  bearish: { icon: "🔴", label: "Bearish Pressure", cls: "text-rose-500 border-rose-500/30 bg-rose-500/10" },
  mixed: { icon: "🟡", label: "Mixed Signals", cls: "text-amber-500 border-amber-500/30 bg-amber-500/10" },
  volatility: { icon: "🟣", label: "Volatility Risk", cls: "text-purple-400 border-purple-400/30 bg-purple-400/10" },
  limited: { icon: "⚪", label: "Limited Market Impact", cls: "text-muted-foreground border-border bg-secondary" },
};

const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: "High Confidence",
  medium: "Medium Confidence",
  low: "Low Confidence",
};


export function MarketNewsCard() {
  const q = useQuery({
    queryKey: ["market-news"],
    queryFn: () => getMarketNews(),
    staleTime: FIFTEEN_MIN,
    refetchInterval: FIFTEEN_MIN,
    refetchOnWindowFocus: true,
  });

  const items = (q.data?.items ?? []).slice(0, 3);
  const available = q.data?.available ?? false;

  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">📰 Market-Moving News</h3>
        <span
          className="text-[10px] text-muted-foreground"
          title={q.data?.fetchedAt ? `Checked ${fmtCTFull(q.data.fetchedAt)}` : undefined}
        >
          {q.isFetching
            ? "checking…"
            : q.data?.fetchedAt
              ? fmtCTTime(q.data.fetchedAt)
              : ""}
        </span>
      </div>

      {q.isLoading && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">Checking credible sources…</p>
      )}

      {!q.isLoading && !available && (
        <p className="mt-1.5 text-[11px] text-amber-500">
          News sources unavailable right now — headlines can't be verified.
        </p>
      )}

      {!q.isLoading && available && items.length === 0 && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          No major market-moving news detected. Current price movement is more likely being driven by
          positioning, technical levels, or normal market activity.
        </p>
      )}

      {items.length > 0 && (
        <ul className="mt-1.5 space-y-1.5">
          {items.map((n) => (
            <li key={n.url || n.title} className="text-[11px] leading-snug">
              <a
                href={n.url || undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground hover:text-primary hover:underline"
              >
                {n.title}
              </a>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                <span title={fmtCTFull(n.publishedAt)}>{fmtCTTime(n.publishedAt)}</span>
                <span>•</span>
                <span>{n.source}</span>
                {n.tags.slice(0, 2).map((t) => (
                  <span
                    key={t}
                    className="rounded border border-border bg-secondary px-1 py-px text-[9px] text-muted-foreground"
                  >
                    {t}
                  </span>
                ))}
              </div>
              {n.pressure && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded border px-1 py-px text-[9px] font-medium ${PRESSURE_META[n.pressure].cls}`}
                  >
                    {PRESSURE_META[n.pressure].icon} {PRESSURE_META[n.pressure].label}
                  </span>
                  {n.confidence && (
                    <span className="text-[9px] text-muted-foreground">
                      {CONFIDENCE_LABEL[n.confidence]}
                    </span>
                  )}
                </div>
              )}
              {n.rationale && (
                <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{n.rationale}</p>
              )}

            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
