import type { GexStructure } from "@/lib/gex-engine";
import type { ConfluenceZone } from "@/lib/confluence-engine";

type Props = {
  spxSpyEq: GexStructure | null;   // SPX structure projected onto SPY scale (or null)
  spy: GexStructure | null;
  spot: number | null;
  topConfluence: ConfluenceZone | null;
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

function Chip({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | null;
  tone: string;
}) {
  return (
    <div className={`rounded-md border px-2 py-1 font-mono ${tone}`}>
      <div className="text-[9px] uppercase tracking-wider opacity-70">{label}</div>
      <div className="text-sm font-semibold">{value != null ? fmt(value) : "—"}</div>
    </div>
  );
}

export function KeyLevelsPanel({ spxSpyEq, spy, spot, topConfluence }: Props) {
  return (
    <section className="rounded-xl border border-primary/30 bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Key Levels
        </h2>
        <div className="text-[11px] font-mono text-muted-foreground">
          Spot <span className="text-foreground font-semibold">${fmt(spot)}</span>
        </div>
      </div>

      <div className="space-y-2">
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground/80">
            SPX → SPY (institutional, converted)
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <Chip
              label="Gamma Wall"
              value={spxSpyEq?.gammaWall ?? null}
              tone="border-violet-500/40 bg-violet-500/10 text-violet-200"
            />
            <Chip
              label="Call Wall"
              value={spxSpyEq?.callWall ?? null}
              tone="border-rose-500/40 bg-rose-500/10 text-rose-200"
            />
            <Chip
              label="Put Wall"
              value={spxSpyEq?.putWall ?? null}
              tone="border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
            />
            <Chip
              label="Gamma Flip"
              value={spxSpyEq?.gammaFlip ?? null}
              tone="border-sky-500/40 bg-sky-500/10 text-sky-200"
            />
          </div>
        </div>

        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground/80">
            SPY (confirmation)
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <Chip
              label="Gamma Wall"
              value={spy?.gammaWall ?? null}
              tone="border-violet-500/30 bg-violet-500/5 text-violet-200/90"
            />
            <Chip
              label="Call Wall"
              value={spy?.callWall ?? null}
              tone="border-rose-500/30 bg-rose-500/5 text-rose-200/90"
            />
            <Chip
              label="Put Wall"
              value={spy?.putWall ?? null}
              tone="border-emerald-500/30 bg-emerald-500/5 text-emerald-200/90"
            />
            <Chip
              label="Gamma Flip"
              value={spy?.gammaFlip ?? null}
              tone="border-sky-500/30 bg-sky-500/5 text-sky-200/90"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-2 py-1.5">
          <span className="text-[10px] uppercase tracking-wider text-amber-300">
            Highest Confluence
          </span>
          {topConfluence ? (
            <>
              <span className="font-mono text-base font-bold text-amber-100">
                {fmt(topConfluence.level)}
              </span>
              <span className="text-[10px] text-amber-200/80">
                {topConfluence.contributors.map((c) => `${c.symbol} ${c.label}`).join(" + ")}
              </span>
            </>
          ) : (
            <span className="text-[11px] text-muted-foreground">No confluence detected</span>
          )}
        </div>
      </div>
    </section>
  );
}
