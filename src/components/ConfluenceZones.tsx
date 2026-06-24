import type { ConfluenceZone } from "@/lib/confluence-engine";
import { strengthTone } from "@/lib/confluence-engine";

export function ConfluenceZones({ zones }: { zones: ConfluenceZone[] }) {
  if (!zones.length) {
    return (
      <section className="rounded-xl border border-border bg-card p-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Confluence Zones
        </h2>
        <p className="mt-1 text-[11px] text-muted-foreground">
          No overlapping SPX / SPY levels detected within tolerance.
        </p>
      </section>
    );
  }
  return (
    <section className="rounded-xl border border-border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Confluence Zones
        </h2>
        <span className="text-[10px] text-muted-foreground">
          {zones.length} zone{zones.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {zones.slice(0, 9).map((z, i) => (
          <div
            key={`${z.level}-${i}`}
            className={`rounded-md border px-2 py-1.5 ${strengthTone(z.strength)}`}
          >
            <div className="flex items-baseline justify-between">
              <span className="font-mono text-base font-bold">{z.level.toFixed(2)}</span>
              <span className="text-[9px] uppercase tracking-wider opacity-80">
                {z.strength} CONFLUENCE
              </span>
            </div>
            <div className="mt-0.5 text-[10px] leading-tight opacity-90">
              {z.contributors.map((c, j) => (
                <span key={j}>
                  {j > 0 ? " · " : ""}
                  {c.symbol} {c.label}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
