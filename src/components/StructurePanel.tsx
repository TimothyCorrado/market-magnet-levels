import type { GexStructure } from "@/lib/gex-engine";
import { formatGEX } from "@/lib/gex-engine";
import { DataQualityBadge } from "@/components/DataQualityBadge";

type Props = {
  title: string;
  symbol: string;
  structure: GexStructure | null;
  loading?: boolean;
  /** Optional fn to convert SPX strike → SPY scale for display labels. */
  convert?: (n: number | null) => number | null;
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

function Row({
  label,
  strike,
  hint,
  tone,
}: {
  label: string;
  strike: number | null;
  hint?: string;
  tone?: string;
}) {
  return (
    <div
      className={`flex items-center justify-between rounded-md border px-2 py-1 font-mono ${
        tone ?? "border-border bg-background/30"
      }`}
    >
      <span className="text-[10px] uppercase tracking-wider opacity-80">{label}</span>
      <span className="flex items-baseline gap-1">
        <span className="text-sm font-semibold">{fmt(strike)}</span>
        {hint && <span className="text-[10px] text-muted-foreground">{hint}</span>}
      </span>
    </div>
  );
}

export function StructurePanel({ title, symbol, structure, loading, convert }: Props) {
  const c = (n: number | null) => (convert && n != null ? convert(n) : n);
  if (!structure) {
    return (
      <section className="rounded-xl border border-border bg-card p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </h2>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {loading ? `Loading ${symbol} chain…` : `${symbol} data unavailable — no synthetic walls generated.`}
        </p>
      </section>
    );
  }
  return (
    <section className="rounded-xl border border-border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </h2>
        <DataQualityBadge symbol={symbol} quality={structure.quality} />
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        <Row
          label="Gamma Wall"
          strike={c(structure.gammaWall)}
          tone="border-violet-500/40 bg-violet-500/10 text-violet-200"
        />
        <Row
          label="Call Wall"
          strike={c(structure.callWall)}
          tone="border-rose-500/40 bg-rose-500/10 text-rose-200"
        />
        <Row
          label="Put Wall"
          strike={c(structure.putWall)}
          tone="border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
        />
        <Row
          label="Gamma Flip"
          strike={c(structure.gammaFlip)}
          tone="border-sky-500/40 bg-sky-500/10 text-sky-200"
        />
        <Row
          label="Highest +GEX"
          strike={c(structure.topPosStrike)}
          hint={formatGEX(structure.largestPositive)}
          tone="border-emerald-500/30 bg-emerald-500/5"
        />
        <Row
          label="Highest −GEX"
          strike={c(structure.topNegStrike)}
          hint={formatGEX(structure.largestNegative)}
          tone="border-rose-500/30 bg-rose-500/5"
        />
      </div>
      <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
        <span>Total Net GEX</span>
        <span
          className={`font-mono font-semibold ${
            structure.totalGEX > 0
              ? "text-emerald-300"
              : structure.totalGEX < 0
                ? "text-rose-300"
                : "text-muted-foreground"
          }`}
        >
          {formatGEX(structure.totalGEX)}
        </span>
      </div>
    </section>
  );
}
