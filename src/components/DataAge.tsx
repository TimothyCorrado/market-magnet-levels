// Live-updating "Updated N seconds ago" pill + shared ticker hook.
// Uses the same tone thresholds everywhere: <5m green, <15m yellow, else red.

import { useEffect, useState } from "react";
import { dataAgeTone, fmtCTRelative, fmtCTFull } from "@/lib/format-ct";

/** Re-render every `ms` so age labels stay live. */
export function useNowTick(ms = 15_000): number {
  const [, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return Date.now();
}

type Props = {
  iso: string | Date | null | undefined;
  /** Optional per-source rows shown in tooltip. */
  sources?: { label: string; iso: string | Date | null | undefined }[];
  className?: string;
  label?: string;
};

export function DataAgeIndicator({ iso, sources, className, label = "Updated" }: Props) {
  useNowTick(15_000);
  const { tone, dot } = dataAgeTone(iso);
  const rel = iso ? fmtCTRelative(iso) : "no data";
  const toneCls =
    tone === "green"
      ? "border-emerald-500/40 text-emerald-300"
      : tone === "yellow"
        ? "border-amber-500/40 text-amber-300"
        : tone === "red"
          ? "border-rose-500/40 text-rose-300"
          : "border-border text-muted-foreground";

  const tip = [
    `Overall: ${fmtCTFull(iso)}`,
    ...(sources ?? []).map((s) => `${s.label}: ${fmtCTFull(s.iso)}`),
  ].join("\n");

  return (
    <span
      title={tip}
      className={`inline-flex items-center gap-1 rounded border bg-secondary/40 px-1.5 py-0.5 text-[10px] font-mono ${toneCls} ${className ?? ""}`}
    >
      <span aria-hidden>{dot}</span>
      <span>
        {label} {rel}
      </span>
    </span>
  );
}

/** Stacked "Previous Snapshot / Current Snapshot" block used in comparison headers. */
export function ComparisonTimestamps({
  priorIso,
  latestIso,
  compact = false,
}: {
  priorIso: string | Date | null | undefined;
  latestIso: string | Date | null | undefined;
  compact?: boolean;
}) {
  const fmt = compact
    ? (v: string | Date | null | undefined) =>
        v ? fmtCTFull(v).replace(/, \d{4}/, "") : "—"
    : fmtCTFull;
  return (
    <div className="flex flex-col gap-0.5 text-[10px] leading-tight">
      <div>
        <span className="uppercase tracking-wider text-muted-foreground">Previous Snapshot</span>
        <div className="font-mono text-foreground">{fmt(priorIso)}</div>
      </div>
      <div className="text-muted-foreground">↓</div>
      <div>
        <span className="uppercase tracking-wider text-muted-foreground">Current Snapshot</span>
        <div className="font-mono text-foreground">{fmt(latestIso)}</div>
      </div>
    </div>
  );
}
