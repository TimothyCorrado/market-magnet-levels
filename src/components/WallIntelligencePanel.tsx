// Wall Intelligence — per-wall Strength / Respect Rate / Distance.
// Pulls Respect Rate from snapshot history; falls back to "—" when no
// history is available yet.

import type { OptionsData } from "@/lib/options.functions";

type Wall = {
  key: "putWall" | "callWall" | "magnet" | "gammaWall";
  label: string;
  strike: number | null;
  strength: number; // 0-10
  respect: number | null; // 0-100
};

type Props = {
  data: OptionsData;
  levels: {
    putWall: { strike: number; putOI: number } | null;
    callWall: { strike: number; callOI: number } | null;
    magnet: { strike: number; totalOI: number } | null;
    gammaWall: { strike: number; combinedGammaScore: number } | null;
  };
  snapshots: Array<{
    ticker: string;
    captured_at: string;
    spot: number | null;
    put_wall: number | null;
    call_wall: number | null;
    magnet: number | null;
    gamma_wall: number | null;
  }>;
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  });
}

function computeStrength(oi: number, totalOI: number): number {
  if (!totalOI) return 0;
  const ratio = oi / totalOI;
  return Math.min(10, Math.round(ratio * 100));
}

function computeRespectRate(
  snapshots: Props["snapshots"],
  ticker: string,
  kind: Wall["key"],
): number | null {
  const rows = snapshots.filter((s) => s.ticker === ticker).slice(-20);
  if (rows.length < 4) return null;
  let hits = 0;
  let trials = 0;
  for (const r of rows) {
    if (r.spot == null) continue;
    const wall =
      kind === "putWall"
        ? r.put_wall
        : kind === "callWall"
          ? r.call_wall
          : kind === "magnet"
            ? r.magnet
            : r.gamma_wall;
    if (wall == null) continue;
    trials += 1;
    const dist = Math.abs(r.spot - wall) / r.spot;
    if (dist <= 0.003) hits += 1;
  }
  return trials ? Math.round((hits / trials) * 100) : null;
}

export function WallIntelligencePanel({ data, levels, snapshots }: Props) {
  const price = data.price;
  const totalOI = data.strikes.reduce((a, s) => a + s.callOI + s.putOI, 0) || 1;

  const walls: Wall[] = [
    {
      key: "gammaWall",
      label: "Gamma Wall",
      strike: levels.gammaWall?.strike ?? null,
      strength: levels.gammaWall
        ? Math.min(10, Math.round((levels.gammaWall.combinedGammaScore || 0) / 5))
        : 0,
      respect: computeRespectRate(snapshots, data.ticker, "gammaWall"),
    },
    {
      key: "callWall",
      label: "Call Wall",
      strike: levels.callWall?.strike ?? null,
      strength: computeStrength(levels.callWall?.callOI ?? 0, totalOI),
      respect: computeRespectRate(snapshots, data.ticker, "callWall"),
    },
    {
      key: "putWall",
      label: "Put Wall",
      strike: levels.putWall?.strike ?? null,
      strength: computeStrength(levels.putWall?.putOI ?? 0, totalOI),
      respect: computeRespectRate(snapshots, data.ticker, "putWall"),
    },
    {
      key: "magnet",
      label: "Magnet",
      strike: levels.magnet?.strike ?? null,
      strength: computeStrength(levels.magnet?.totalOI ?? 0, totalOI),
      respect: computeRespectRate(snapshots, data.ticker, "magnet"),
    },
  ];

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-foreground">
        Wall Intelligence
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <th className="py-1.5">Wall</th>
              <th className="py-1.5">Strike</th>
              <th className="py-1.5">Strength</th>
              <th className="py-1.5">Respect</th>
              <th className="py-1.5">Distance</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {walls.map((w) => {
              const dist =
                w.strike != null ? ((w.strike - price) / price) * 100 : null;
              return (
                <tr key={w.key} className="border-b border-border/50">
                  <td className="py-1.5">{w.label}</td>
                  <td className="py-1.5">{fmt(w.strike)}</td>
                  <td className="py-1.5">
                    <div className="flex items-center gap-1.5">
                      <span>{w.strength}/10</span>
                      <div className="h-1.5 w-16 overflow-hidden rounded bg-muted">
                        <div
                          className="h-full bg-primary"
                          style={{ width: `${w.strength * 10}%` }}
                        />
                      </div>
                    </div>
                  </td>
                  <td className="py-1.5">{w.respect == null ? "—" : `${w.respect}%`}</td>
                  <td
                    className={`py-1.5 ${
                      dist == null
                        ? ""
                        : dist > 0
                          ? "text-emerald-300"
                          : "text-rose-300"
                    }`}
                  >
                    {dist == null ? "—" : `${dist >= 0 ? "+" : ""}${dist.toFixed(2)}%`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
