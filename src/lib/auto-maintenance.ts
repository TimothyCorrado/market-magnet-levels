import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { backfillChangeLog, syncRoadmap } from "@/lib/ai-review.functions";

export type AutoMaintenanceResult = {
  ranAt: string;
  inserted: number;
  insertedFeatures: string[];
  moved: { from: "planned" | "in_progress"; feature: string }[];
  ok: boolean;
};

/**
 * Auto-maintenance hook: on first mount (and whenever `features` changes by
 * length), silently backfills any missing change-log entries and syncs the
 * roadmap so the user never needs to click "Rescan" / "Generate Missing
 * Change Logs" / "Sync Roadmap" manually.
 *
 * Result is also exposed on `window.__marketWallsMaintenance` so the AI
 * Review Package can render a "Last Auto-Maintenance Run" summary.
 */
export function useAutoMaintenance(
  features: Array<{
    feature: string;
    description: string;
    category: string;
    version: string;
    entry_date?: string;
    entry_at?: string;
  }>,
): AutoMaintenanceResult | null {
  const [result, setResult] = useState<AutoMaintenanceResult | null>(null);
  const backfill = useServerFn(backfillChangeLog);
  const sync = useServerFn(syncRoadmap);
  const ranKeyRef = useRef<string>("");

  useEffect(() => {
    const key = `${features.length}`;
    if (ranKeyRef.current === key) return;
    ranKeyRef.current = key;
    let cancelled = false;
    (async () => {
      try {
        const [bf, sr] = await Promise.all([
          backfill({ data: { features } }).catch(() => ({ inserted: 0, features: [] as string[] })),
          sync({
            data: { implementedFeatures: features.map((f) => f.feature) },
          }).catch(() => ({ moved: [] as { from: "planned" | "in_progress"; feature: string }[] })),
        ]);
        if (cancelled) return;
        const out: AutoMaintenanceResult = {
          ranAt: new Date().toISOString(),
          inserted: bf.inserted,
          insertedFeatures: bf.features ?? [],
          moved: sr.moved,
          ok: true,
        };
        setResult(out);
        if (typeof window !== "undefined") {
          (window as any).__marketWallsMaintenance = out;
        }
      } catch {
        // silent — auto-maintenance never blocks the UI
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [features, backfill, sync]);

  return result;
}
