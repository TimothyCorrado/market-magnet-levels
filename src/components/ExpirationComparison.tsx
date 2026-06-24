// Expiration Comparison Table — fetches the next N expirations of the
// selected ticker and tabulates per-expiry metrics.

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData } from "@/lib/options.functions";
import { computeExpirationMetrics, type ExpirationMetrics } from "@/lib/expiration-engine";

type Props = {
  data: OptionsData;
};

type SortKey = "dte" | "dominance" | "expectedMove";

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  });
}

export function ExpirationComparison({ data }: Props) {
  const fetchFn = useServerFn(fetchOptions);
  const [sortBy, setSortBy] = useState<SortKey>("dte");
  const [limit, setLimit] = useState(5);

  // Pick up the next `limit` expirations (always include current).
  const targets = useMemo(() => {
    const list = data.expirations ?? [];
    const todayIso = new Date().toISOString().slice(0, 10);
    const upcoming = list.filter((e) => e.date >= todayIso).slice(0, limit);
    if (!upcoming.find((e) => e.date === data.expiration)) {
      upcoming.unshift({ date: data.expiration, unix: 0 });
    }
    return upcoming.slice(0, limit);
  }, [data.expirations, data.expiration, limit]);

  const queries = useQuery({
    queryKey: ["expirationComparison", data.ticker, targets.map((t) => t.date).join(",")],
    queryFn: async () => {
      const out: ExpirationMetrics[] = [];
      for (const t of targets) {
        try {
          const d =
            t.date === data.expiration
              ? data
              : await fetchFn({ data: { ticker: data.ticker, expiration: t.date } });
          out.push(computeExpirationMetrics(d));
        } catch {
          // Skip failed expirations rather than tank the whole table.
        }
      }
      return out;
    },
    staleTime: 60_000,
  });

  const rows = useMemo(() => {
    const r = queries.data ?? [];
    const sorted = r.slice().sort((a, b) => {
      if (sortBy === "dte") return a.dte - b.dte;
      if (sortBy === "dominance") return b.dominanceScore - a.dominanceScore;
      return (b.expectedMove ?? 0) - (a.expectedMove ?? 0);
    });
    return sorted;
  }, [queries.data, sortBy]);

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
          Expiration Comparison
        </h2>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-muted-foreground">Sort:</span>
          {(["dte", "dominance", "expectedMove"] as SortKey[]).map((k) => (
            <button
              key={k}
              onClick={() => setSortBy(k)}
              className={`rounded-md border px-2 py-0.5 transition ${
                sortBy === k
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {k === "dte" ? "DTE" : k === "dominance" ? "Dominance" : "Expected Move"}
            </button>
          ))}
          <span className="text-muted-foreground">·</span>
          {[3, 5, 8].map((n) => (
            <button
              key={n}
              onClick={() => setLimit(n)}
              className={`rounded-md border px-2 py-0.5 transition ${
                limit === n
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              Top {n}
            </button>
          ))}
        </div>
      </div>

      {queries.isLoading && (
        <div className="py-6 text-center text-xs text-muted-foreground">
          Loading expirations…
        </div>
      )}

      {!queries.isLoading && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-1.5">Expiration</th>
                <th className="py-1.5">DTE</th>
                <th className="py-1.5">Put Wall</th>
                <th className="py-1.5">Call Wall</th>
                <th className="py-1.5">Magnet</th>
                <th className="py-1.5">Gamma Wall</th>
                <th className="py-1.5">Dominance</th>
                <th className="py-1.5">Exp Move</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map((r) => (
                <tr key={r.expiration} className="border-b border-border/50">
                  <td className="py-1.5">{r.expiration}</td>
                  <td className="py-1.5">{r.dte}d</td>
                  <td className="py-1.5">{fmt(r.putWall)}</td>
                  <td className="py-1.5">{fmt(r.callWall)}</td>
                  <td className="py-1.5">{fmt(r.magnet)}</td>
                  <td className="py-1.5">{fmt(r.gammaWall)}</td>
                  <td
                    className={`py-1.5 ${
                      r.dominanceScore >= 60
                        ? "text-rose-300"
                        : r.dominanceScore >= 30
                          ? "text-amber-300"
                          : "text-emerald-300"
                    }`}
                  >
                    {r.dominanceScore}%
                  </td>
                  <td className="py-1.5">±{fmt(r.expectedMove)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
