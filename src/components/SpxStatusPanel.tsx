// SPX Data Status Panel
// ---------------------
// Surfaces, in one strip, what the user always needs to know about the SPX
// institutional layer:
//   - SPX Source           CBOE | CSV Upload | Unavailable
//   - SPX Data Timestamp   ISO timestamp + relative age
//   - SPY Source           Yahoo Finance (or whatever the SPY feed reports)
//   - Greeks               Real | Calculated | Missing
//
// Also hosts the manual CSV upload button (primary fallback when the backend
// CBOE fetch is unavailable) and renders the explicit
// "SPX data unavailable — using SPY-only mode." notice. Never synthesises data.

import { useRef, useState } from "react";
import { parseSpxCsv } from "@/lib/spx-csv";
import type { OptionsData } from "@/lib/options.functions";

export type SpxStatus = {
  source: "CBOE" | "CSV Upload" | "Unavailable";
  timestamp: string | null;
  loading: boolean;
  error: string | null;
  spxRowCount: number | null;
};

type Props = {
  status: SpxStatus;
  spySource: string;
  greeks: "Real" | "Calculated" | "Missing";
  greeksRealPct?: number;
  onCsvParsed: (data: OptionsData, meta: { fileName: string; rowCount: number; uploadedAt: string }) => void;
  onClearCsv?: () => void;
  hasCsvOverride: boolean;
  onRefetchCboe?: () => void;
};

function relAge(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function sourceTone(s: SpxStatus["source"]): string {
  if (s === "CBOE") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-200";
  if (s === "CSV Upload") return "border-sky-500/40 bg-sky-500/10 text-sky-200";
  return "border-amber-500/40 bg-amber-500/10 text-amber-200";
}

function greeksTone(g: Props["greeks"]): string {
  if (g === "Real") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-200";
  if (g === "Calculated") return "border-sky-500/40 bg-sky-500/10 text-sky-200";
  return "border-rose-500/40 bg-rose-500/10 text-rose-200";
}

export function SpxStatusPanel({
  status,
  spySource,
  greeks,
  greeksRealPct,
  onCsvParsed,
  onClearCsv,
  hasCsvOverride,
  onRefetchCboe,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFile = async (file: File) => {
    setUploadError(null);
    setUploading(true);
    try {
      const text = await file.text();
      const parsed = parseSpxCsv(text, file.name);
      onCsvParsed(parsed.data, {
        fileName: parsed.fileName,
        rowCount: parsed.rowCount,
        uploadedAt: parsed.uploadedAt,
      });
    } catch (e: any) {
      setUploadError(e?.message ?? String(e));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const unavailable = status.source === "Unavailable" && !status.loading;

  return (
    <section className="rounded-xl border border-border bg-card p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Data Status
        </h2>
        <div className="flex items-center gap-1.5">
          {onRefetchCboe && (
            <button
              onClick={onRefetchCboe}
              disabled={status.loading}
              className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-50"
              title="Retry CBOE Delayed Quotes fetch"
            >
              {status.loading ? "Fetching…" : "Retry CBOE"}
            </button>
          )}
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
            }}
          />
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
            title="Upload SPX options chain CSV (Expiration, Strike, Call/Put OI/IV/Gamma/Volume)"
          >
            {uploading ? "Parsing…" : "Upload SPX CSV"}
          </button>
          {hasCsvOverride && onClearCsv && (
            <button
              onClick={onClearCsv}
              className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground"
              title="Discard uploaded CSV and revert to backend feed"
            >
              Clear CSV
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <div className={`rounded-md border px-2 py-1 ${sourceTone(status.source)}`}>
          <div className="text-[9px] uppercase tracking-wider opacity-80">SPX Source</div>
          <div className="font-mono text-sm font-semibold">{status.source}</div>
          {status.spxRowCount != null && status.source !== "Unavailable" && (
            <div className="text-[9px] opacity-70">{status.spxRowCount.toLocaleString()} rows</div>
          )}
        </div>
        <div className="rounded-md border border-border bg-secondary/40 px-2 py-1">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground">SPX Timestamp</div>
          <div className="font-mono text-[11px] text-foreground">
            {status.timestamp ? new Date(status.timestamp).toLocaleString() : "—"}
          </div>
          <div className="text-[9px] text-muted-foreground">{relAge(status.timestamp)}</div>
        </div>
        <div className="rounded-md border border-border bg-secondary/40 px-2 py-1">
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground">SPY Source</div>
          <div className="font-mono text-sm font-semibold text-foreground">{spySource}</div>
        </div>
        <div className={`rounded-md border px-2 py-1 ${greeksTone(greeks)}`}>
          <div className="text-[9px] uppercase tracking-wider opacity-80">Greeks</div>
          <div className="font-mono text-sm font-semibold">{greeks}</div>
          {greeksRealPct != null && (
            <div className="text-[9px] opacity-70">{Math.round(greeksRealPct * 100)}% real</div>
          )}
        </div>
      </div>

      {status.error && !hasCsvOverride && (
        <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
          Backend CBOE fetch failed: <span className="font-mono">{status.error}</span>
        </div>
      )}

      {unavailable && (
        <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-100">
          <span className="font-semibold">SPX data unavailable — using SPY-only mode.</span>
          <span className="ml-1 text-amber-200/80">
            Retry the backend fetch or upload an SPX options chain CSV to enable the institutional layer.
          </span>
        </div>
      )}

      {uploadError && (
        <div className="mt-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200">
          CSV error: <span className="font-mono">{uploadError}</span>
        </div>
      )}

      <div className="mt-2 text-[10px] text-muted-foreground">
        CSV columns required: Expiration, Strike, Call OI, Put OI, Call IV, Put IV, Call Gamma, Put Gamma, Call Volume, Put Volume.
      </div>
    </section>
  );
}
