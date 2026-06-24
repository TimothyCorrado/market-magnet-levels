import type { GexStructure } from "@/lib/gex-engine";

export function DataQualityBadge({
  symbol,
  quality,
}: {
  symbol: string;
  quality: GexStructure["quality"];
}) {
  const tone =
    quality.overall === "Real Gamma"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
      : quality.overall === "Calculated Gamma"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
        : "border-rose-500/40 bg-rose-500/10 text-rose-200";
  const detail = quality.oiProxy
    ? `${quality.feed} · Proxy OI (no real OI returned)`
    : `${quality.feed} · ${Math.round(quality.realPct * 100)}% real γ · ${Math.round(quality.calculatedPct * 100)}% calc`;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-mono ${tone}`}
      title={detail}
    >
      <span className="opacity-70">{symbol}</span>
      <span className="font-semibold">{quality.overall}</span>
      <span className="opacity-70">· {quality.feed}</span>
    </span>
  );
}
