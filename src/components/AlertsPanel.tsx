// Alerts Panel — surfaces wall touches, migrations, dominance spikes and
// confluence reaches as toasts plus an inline rolling list. In-memory only.

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { ExpirationMetrics } from "@/lib/expiration-engine";

type Alert = {
  id: string;
  time: string;
  kind: "touch" | "migration" | "dominance" | "confluence";
  message: string;
  tone: "info" | "warn" | "danger";
};

type Props = {
  metrics: ExpirationMetrics;
  livePrice: number | null;
};

function within(a: number | null | undefined, b: number | null | undefined, tolPct: number) {
  if (a == null || b == null || !isFinite(a) || !isFinite(b)) return false;
  return Math.abs(a - b) / b <= tolPct;
}

export function AlertsPanel({ metrics, livePrice }: Props) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const seen = useRef<Set<string>>(new Set());
  const lastWalls = useRef<{
    putWall: number | null;
    callWall: number | null;
    gammaWall: number | null;
    magnet: number | null;
  } | null>(null);

  useEffect(() => {
    const push = (a: Omit<Alert, "id" | "time">) => {
      const id = `${a.kind}:${a.message}`;
      if (seen.current.has(id)) return;
      seen.current.add(id);
      window.setTimeout(() => seen.current.delete(id), 60_000);
      const entry: Alert = {
        ...a,
        id: `${id}:${Date.now()}`,
        time: new Date().toLocaleTimeString(),
      };
      setAlerts((prev) => [entry, ...prev].slice(0, 20));
      const fn = a.tone === "danger" ? toast.error : a.tone === "warn" ? toast.warning : toast;
      fn(a.message);
    };

    const price = livePrice ?? metrics.price;
    if (price != null) {
      if (within(price, metrics.gammaWall, 0.001)) {
        push({ kind: "touch", message: `Price touched Gamma Wall ${metrics.gammaWall}`, tone: "warn" });
      }
      if (within(price, metrics.magnet, 0.001)) {
        push({ kind: "touch", message: `Price touched Magnet ${metrics.magnet}`, tone: "info" });
      }
      if (within(price, metrics.callWall, 0.001)) {
        push({ kind: "touch", message: `Price touched Call Wall ${metrics.callWall}`, tone: "warn" });
      }
      if (within(price, metrics.putWall, 0.001)) {
        push({ kind: "touch", message: `Price touched Put Wall ${metrics.putWall}`, tone: "warn" });
      }
    }

    if (metrics.dominanceScore >= 60) {
      push({
        kind: "dominance",
        message: `Gamma Dominance ${metrics.dominanceScore}% — gamma-driven regime`,
        tone: "warn",
      });
    }

    // Confluence: walls within 0.2% of each other.
    const w = [metrics.gammaWall, metrics.callWall, metrics.putWall, metrics.magnet].filter(
      (x): x is number => x != null,
    );
    for (let i = 0; i < w.length; i++) {
      for (let j = i + 1; j < w.length; j++) {
        if (within(w[i], w[j], 0.002)) {
          push({
            kind: "confluence",
            message: `High Confluence Zone near ${Math.round(((w[i] + w[j]) / 2) * 100) / 100}`,
            tone: "info",
          });
        }
      }
    }

    // Migration since last tick.
    const cur = {
      putWall: metrics.putWall,
      callWall: metrics.callWall,
      gammaWall: metrics.gammaWall,
      magnet: metrics.magnet,
    };
    const prev = lastWalls.current;
    if (prev) {
      const checkMig = (label: string, a: number | null, b: number | null) => {
        if (a == null || b == null || a === b) return;
        const delta = Math.abs(a - b);
        const grade = delta >= 5 ? "Major" : delta >= 2 ? "Moderate" : "Minor";
        push({
          kind: "migration",
          message: `${label} migrated ${b} → ${a} (${grade})`,
          tone: grade === "Major" ? "danger" : "info",
        });
      };
      checkMig("Gamma Wall", cur.gammaWall, prev.gammaWall);
      checkMig("Call Wall", cur.callWall, prev.callWall);
      checkMig("Put Wall", cur.putWall, prev.putWall);
      checkMig("Magnet", cur.magnet, prev.magnet);
    }
    lastWalls.current = cur;
  }, [metrics, livePrice]);

  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-foreground">
          Alerts
        </h2>
        <span className="text-[10px] text-muted-foreground">Live · in-memory</span>
      </div>
      {alerts.length === 0 ? (
        <p className="py-3 text-center text-xs text-muted-foreground">
          No active alerts. Monitoring price, walls, dominance and confluence.
        </p>
      ) : (
        <ul className="space-y-1 text-xs">
          {alerts.map((a) => (
            <li
              key={a.id}
              className={`flex items-start justify-between gap-2 rounded-md border px-2 py-1 ${
                a.tone === "danger"
                  ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                  : a.tone === "warn"
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                    : "border-border bg-secondary/40 text-foreground"
              }`}
            >
              <span>{a.message}</span>
              <span className="font-mono text-[10px] opacity-70">{a.time}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
