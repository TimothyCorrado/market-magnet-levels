import { useEffect, useRef, useState } from "react";
import { useFuturesQuote } from "@/lib/useFuturesQuote";

type Props = {
  marketOpen: boolean;
  /** SPY-scale gamma wall — to classify ES position. */
  spyGammaWall: number | null;
  /** SPX-scale gamma wall — convert ES with ~1:1 ratio (ES tracks SPX). */
  spxGammaWall: number | null;
  /** Optional confluence range on SPX scale. */
  spxConfluence?: { low: number; high: number } | null;
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
}

export function ESVIXPanel({ marketOpen, spxGammaWall, spxConfluence }: Props) {
  const es = useFuturesQuote("ES=F", marketOpen);
  const vix = useFuturesQuote("^VIX", marketOpen);

  // Track VIX direction (1-bar comparison)
  const prevVix = useRef<number | null>(null);
  const [vixDir, setVixDir] = useState<"Rising" | "Falling" | "Neutral">("Neutral");
  useEffect(() => {
    const v = vix.data?.price ?? null;
    if (v != null && prevVix.current != null) {
      const diff = v - prevVix.current;
      if (Math.abs(diff) < 0.05) setVixDir("Neutral");
      else if (diff > 0) setVixDir("Rising");
      else setVixDir("Falling");
    }
    if (v != null) prevVix.current = v;
  }, [vix.data?.price]);

  const esPx = es.data?.price ?? null;
  let esPos: { label: string; tone: string } = {
    label: "—",
    tone: "border-border bg-secondary text-muted-foreground",
  };
  if (esPx != null && spxGammaWall != null) {
    if (
      spxConfluence &&
      esPx >= spxConfluence.low &&
      esPx <= spxConfluence.high
    ) {
      esPos = {
        label: "Inside Confluence",
        tone: "border-amber-500/40 bg-amber-500/10 text-amber-200",
      };
    } else if (esPx > spxGammaWall) {
      esPos = {
        label: "Above Gamma Wall",
        tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
      };
    } else {
      esPos = {
        label: "Below Gamma Wall",
        tone: "border-rose-500/40 bg-rose-500/10 text-rose-200",
      };
    }
  }

  const vixTone =
    vixDir === "Rising"
      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
      : vixDir === "Falling"
        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
        : "border-border bg-secondary text-muted-foreground";

  return (
    <section className="rounded-xl border border-border bg-card p-3 shadow-sm">
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        ES / VIX Confirmation
      </h2>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-md border border-border bg-background/40 p-2">
          <div className="flex items-baseline justify-between">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              ES Futures
            </span>
            <span className="font-mono text-base font-semibold">
              {fmt(esPx)}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-[10px] text-muted-foreground">vs SPX Gamma Wall</span>
            <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-mono ${esPos.tone}`}>
              {esPos.label}
            </span>
          </div>
        </div>
        <div className="rounded-md border border-border bg-background/40 p-2">
          <div className="flex items-baseline justify-between">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              VIX
            </span>
            <span className="font-mono text-base font-semibold">
              {fmt(vix.data?.price)}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-[10px] text-muted-foreground">Direction</span>
            <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-mono ${vixTone}`}>
              {vixDir}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
