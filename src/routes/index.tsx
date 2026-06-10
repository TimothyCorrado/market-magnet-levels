import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData, type StrikeRow } from "@/lib/options.functions";
import { saveSnapshot, listSnapshots } from "@/lib/snapshots.functions";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "ShowzMarketWallz — Options Support, Resistance & Magnet Levels" },
      {
        name: "description",
        content:
          "Free, simple options-based support, resistance and magnet levels for SPY, QQQ and major tickers using Yahoo Finance data.",
      },
      { property: "og:title", content: "ShowzMarketWallz" },
      {
        property: "og:description",
        content:
          "Call walls, put walls, OI magnets and estimated gamma levels in a clean dashboard.",
      },
    ],
  }),
  component: Dashboard,
});

const QUICK_TICKERS = ["SPY", "QQQ", "NVDA", "AAPL", "MSFT", "AMZN", "META", "TSLA"];

type RangeKey = "tight" | "normal" | "wide";
const RANGE_PCT: Record<RangeKey, number> = { tight: 0.01, normal: 0.03, wide: 0.05 };

type LevelKind = "call" | "put" | "magnet" | "gamma";

type ScoredRow = StrikeRow & {
  strength: number;
  confluence: number;
  tags: string[];
  distPct: number;
};

type Levels = {
  callWall: ScoredRow | null;
  putWall: ScoredRow | null;
  magnet: ScoredRow | null;
  gammaWall: ScoredRow | null;
  supports: ScoredRow[]; // top 5
  resistances: ScoredRow[]; // top 5
  visible: ScoredRow[]; // top 15 nearest
  pool: ScoredRow[];
};

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n as number)) return "—";
  return Number(n).toLocaleString(undefined, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}
function fmtInt(n: number | null | undefined) {
  if (n == null || !isFinite(n as number)) return "—";
  return Math.round(n).toLocaleString();
}
function pct(price: number, strike: number | null) {
  if (strike == null) return "";
  const v = ((strike - price) / price) * 100;
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}
function ageString(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

function scorePool(strikes: StrikeRow[], price: number): ScoredRow[] {
  if (!strikes.length) return [];
  const sorted = strikes.slice().sort((a, b) => a.strike - b.strike);
  const maxOI = Math.max(1, ...sorted.map((s) => s.totalOI));
  const maxVol = Math.max(1, ...sorted.map((s) => s.callVol + s.putVol));
  const maxGamma = Math.max(1e-9, ...sorted.map((s) => s.combinedGammaScore));

  return sorted.map((s, i) => {
    const prev = sorted[i - 1];
    const next = sorted[i + 1];
    const neighborAvg =
      ((prev?.totalOI ?? s.totalOI) + (next?.totalOI ?? s.totalOI)) / 2 || 1;
    const oiScore = (s.totalOI / maxOI) * 4;
    const relScore = Math.min(3, (s.totalOI / neighborAvg) * 1.2);
    const volScore = ((s.callVol + s.putVol) / maxVol) * 2;
    const gScore = (s.combinedGammaScore / maxGamma) * 1;
    const strength = Math.max(0, Math.min(10, oiScore + relScore + volScore + gScore));
    const confluence = Math.max(0, Math.min(10, oiScore * 1.5 + volScore * 1.2 + gScore * 2.5));
    return {
      ...s,
      strength,
      confluence,
      tags: [],
      distPct: ((s.strike - price) / price) * 100,
    };
  });
}

function computeLevels(data: OptionsData, rangePct: number): Levels {
  const lo = data.price * (1 - rangePct);
  const hi = data.price * (1 + rangePct);
  const all = scorePool(data.strikes, data.price);
  const band = all.filter((s) => s.strike >= lo && s.strike <= hi);
  const pool = band.length ? band : all;

  const above = pool.filter((s) => s.strike > data.price);
  const below = pool.filter((s) => s.strike < data.price);

  const callWall =
    above.slice().sort((a, b) => b.callOI - a.callOI)[0] ?? null;
  const putWall = below.slice().sort((a, b) => b.putOI - a.putOI)[0] ?? null;
  const magnet = pool.slice().sort((a, b) => b.totalOI - a.totalOI)[0] ?? null;
  const gammaWall =
    above.slice().sort((a, b) => b.callGammaScore - a.callGammaScore)[0] ?? null;

  // Top supports / resistances by strength
  const supports = below.slice().sort((a, b) => b.strength - a.strength).slice(0, 5);
  const resistances = above.slice().sort((a, b) => b.strength - a.strength).slice(0, 5);

  // Visible: 15 closest to price
  const visible = pool
    .slice()
    .sort((a, b) => Math.abs(a.strike - data.price) - Math.abs(b.strike - data.price))
    .slice(0, 15)
    .sort((a, b) => b.strike - a.strike);

  // Tag visible rows
  const tagFor = (r: ScoredRow) => {
    const t: string[] = [];
    if (callWall && r.strike === callWall.strike) t.push("Call Wall");
    if (putWall && r.strike === putWall.strike) t.push("Put Wall");
    if (magnet && r.strike === magnet.strike) t.push("Magnet");
    if (gammaWall && r.strike === gammaWall.strike) t.push("High Gamma");
    return t;
  };
  for (const r of [...visible, ...supports, ...resistances]) r.tags = tagFor(r);
  if (callWall) callWall.tags = tagFor(callWall);
  if (putWall) putWall.tags = tagFor(putWall);
  if (magnet) magnet.tags = tagFor(magnet);
  if (gammaWall) gammaWall.tags = tagFor(gammaWall);

  return { callWall, putWall, magnet, gammaWall, supports, resistances, visible, pool };
}

function computeBias(price: number, levels: Levels) {
  const { callWall, putWall, magnet } = levels;
  const distCall = callWall ? Math.abs(price - callWall.strike) : Infinity;
  const distPut = putWall ? Math.abs(price - putWall.strike) : Infinity;
  const aboveMagnet = magnet ? price > magnet.strike : false;
  const belowMagnet = magnet ? price < magnet.strike : false;
  const closerToCall = distCall < distPut;
  const closerToPut = distPut < distCall;

  let label: "Bullish" | "Bearish" | "Neutral" = "Neutral";
  if (aboveMagnet && closerToCall) label = "Bullish";
  else if (belowMagnet && closerToPut) label = "Bearish";

  const parts: string[] = [];
  if (putWall && callWall) {
    parts.push(
      `Price is trading between Put Wall ${fmt(putWall.strike)} and Call Wall ${fmt(callWall.strike)}`,
    );
  } else if (callWall) {
    parts.push(`Price is below Call Wall ${fmt(callWall.strike)}`);
  } else if (putWall) {
    parts.push(`Price is above Put Wall ${fmt(putWall.strike)}`);
  }
  if (magnet) {
    parts.push(
      aboveMagnet
        ? `and trades above Magnet ${fmt(magnet.strike)}`
        : belowMagnet
          ? `and remains below Magnet ${fmt(magnet.strike)}`
          : `and sits on Magnet ${fmt(magnet.strike)}`,
    );
  }
  const reason = parts.join(" ") + ".";
  return { label, reason };
}

function Dashboard() {
  const [ticker, setTicker] = useState("SPY");
  const [input, setInput] = useState("SPY");
  const [expiration, setExpiration] = useState<string | undefined>(undefined);
  const [range, setRange] = useState<RangeKey>("normal");
  const [debug, setDebug] = useState(false);
  const [detail, setDetail] = useState<{ kind: LevelKind; row: ScoredRow } | null>(null);

  const fetchFn = useServerFn(fetchOptions);
  const saveFn = useServerFn(saveSnapshot);
  const listFn = useServerFn(listSnapshots);

  const query = useQuery({
    queryKey: ["opts", ticker, expiration],
    queryFn: () => fetchFn({ data: { ticker, expiration } }),
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const snapshots = useQuery({
    queryKey: ["snaps", ticker],
    queryFn: () => listFn({ data: { ticker } }),
    staleTime: 60_000,
  });

  const data = query.data;
  const levels = useMemo(
    () => (data ? computeLevels(data, RANGE_PCT[range]) : null),
    [data, range],
  );

  const save = useMutation({
    mutationFn: async () => {
      if (!data || !levels) throw new Error("No data");
      return saveFn({
        data: {
          ticker: data.ticker,
          expiration: data.expiration,
          current_price: data.price,
          call_wall: levels.callWall?.strike ?? null,
          put_wall: levels.putWall?.strike ?? null,
          oi_magnet: levels.magnet?.strike ?? null,
          gamma_wall: levels.gammaWall?.strike ?? null,
          gamma_magnet: data.gammaMagnet,
        },
      });
    },
    onSuccess: () => {
      toast.success("Snapshot saved");
      snapshots.refetch();
    },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  function submitTicker() {
    const t = input.trim().toUpperCase();
    if (!t) return;
    setTicker(t);
    setExpiration(undefined);
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card/40 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              Showz<span className="text-primary">Market</span>Wallz
            </h1>
            <p className="text-xs text-muted-foreground">
              Options-based walls, magnets and estimated gamma — Yahoo Finance data
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value.toUpperCase())}
              onKeyDown={(e) => e.key === "Enter" && submitTicker()}
              placeholder="Ticker"
              className="w-32 rounded-md border border-input bg-input/40 px-3 py-1.5 text-sm font-mono tracking-wider outline-none focus:border-primary"
            />
            <button
              onClick={submitTicker}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              Load
            </button>
          </div>
        </div>
        <div className="mx-auto flex max-w-7xl flex-wrap gap-1.5 px-4 pb-3">
          {QUICK_TICKERS.map((t) => (
            <button
              key={t}
              onClick={() => {
                setInput(t);
                setTicker(t);
                setExpiration(undefined);
              }}
              className={`rounded-md border px-2.5 py-1 text-xs font-mono transition ${
                ticker === t
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-secondary text-muted-foreground hover:text-foreground"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6">
        <ExpirationBar data={data} expiration={expiration} setExpiration={setExpiration} />

        {data && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3">
            <span className="text-xs uppercase tracking-wider text-muted-foreground">
              Strike Range
            </span>
            {(["tight", "normal", "wide"] as RangeKey[]).map((r) => (
              <Chip key={r} active={range === r} onClick={() => setRange(r)}>
                {r === "tight" ? "Tight ±1%" : r === "normal" ? "Normal ±3%" : "Wide ±5%"}
              </Chip>
            ))}
            <span className="ml-auto flex items-center gap-2 text-xs">
              <label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
                <input
                  type="checkbox"
                  checked={debug}
                  onChange={(e) => setDebug(e.target.checked)}
                  className="accent-primary"
                />
                Show Raw Data
              </label>
            </span>
          </div>
        )}

        {query.isLoading && (
          <div className="rounded-lg border border-border bg-card p-8 text-center text-muted-foreground">
            Loading {ticker} options…
          </div>
        )}
        {query.error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive-foreground">
            {(query.error as Error).message}
          </div>
        )}

        {data && levels && (
          <>
            <DataStatus data={data} />
            <KeyLevels
              data={data}
              levels={levels}
              onSave={() => save.mutate()}
              saving={save.isPending}
              onDetail={(kind, row) => setDetail({ kind, row })}
            />
            <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
              <SummaryCard data={data} levels={levels} />
              <StrikeChart data={data} levels={levels} />
            </div>
            <TopLevelsTable price={data.price} levels={levels} />
            <Snapshots rows={snapshots.data ?? []} />
            {debug && <RawDataTable rows={levels.pool} price={data.price} />}
          </>
        )}
      </main>

      <footer className="border-t border-border py-6 text-center text-xs text-muted-foreground">
        Data: Yahoo Finance. Gamma is an estimate from implied volatility — not true dealer GEX.
      </footer>

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="max-w-md">
          {detail && (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono">
                  {detail.kind === "call"
                    ? "Call Wall"
                    : detail.kind === "put"
                      ? "Put Wall"
                      : detail.kind === "magnet"
                        ? "Magnet"
                        : "Est. Gamma Wall"}{" "}
                  · {fmt(detail.row.strike)}
                </DialogTitle>
                <DialogDescription>
                  Why this strike was selected as a key level.
                </DialogDescription>
              </DialogHeader>
              <DetailGrid row={detail.row} price={data!.price} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DetailGrid({ row, price }: { row: ScoredRow; price: number }) {
  const items: [string, string][] = [
    ["Strike", fmt(row.strike)],
    ["Distance %", `${row.distPct >= 0 ? "+" : ""}${row.distPct.toFixed(2)}%`],
    ["Call OI", fmtInt(row.callOI)],
    ["Put OI", fmtInt(row.putOI)],
    ["Total OI", fmtInt(row.totalOI)],
    ["Call Volume", fmtInt(row.callVol)],
    ["Put Volume", fmtInt(row.putVol)],
    ["Est. Gamma Score", row.combinedGammaScore.toFixed(2)],
    ["Strength", `${row.strength.toFixed(1)} / 10`],
    ["Confluence", `${row.confluence.toFixed(1)} / 10`],
  ];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 font-mono text-sm">
        {items.map(([k, v]) => (
          <div key={k} className="rounded-md border border-border bg-secondary/40 p-2">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{k}</div>
            <div className="mt-0.5">{v}</div>
          </div>
        ))}
      </div>
      {row.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {row.tags.map((t) => (
            <span key={t} className="rounded bg-magnet/20 px-2 py-0.5 text-[10px] text-magnet">
              {t}
            </span>
          ))}
        </div>
      )}
      <div className="text-[11px] text-muted-foreground">
        Current price ${fmt(price)}. Strength combines open interest, neighbor relative OI,
        volume and estimated gamma.
      </div>
    </div>
  );
}

function DataStatus({ data }: { data: OptionsData }) {
  const updatedMs = data.cachedAt ? new Date(data.cachedAt).getTime() : Date.now();
  const age = Date.now() - updatedMs;
  const status = data.cached ? "Cached" : "Live";
  const tone =
    status === "Live" ? "text-bull" : status === "Cached" ? "text-magnet" : "text-bear";
  return (
    <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-4 font-mono text-xs">
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Last Updated
        </div>
        <div className="mt-0.5">{new Date(updatedMs).toLocaleTimeString()}</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Data Age
        </div>
        <div className="mt-0.5">{ageString(age)}</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Source</div>
        <div className="mt-0.5">Yahoo Finance</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Status</div>
        <div className={`mt-0.5 font-semibold ${tone}`}>
          {status}
          {data.cached && (
            <span className="ml-2 rounded bg-magnet/20 px-1.5 py-0.5 text-[10px] text-magnet">
              Using Cached Data
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function ExpirationBar({
  data,
  expiration,
  setExpiration,
}: {
  data: OptionsData | undefined;
  expiration: string | undefined;
  setExpiration: (s: string | undefined) => void;
}) {
  if (!data) return null;
  const exps = data.expirations;
  const nearest = exps[0]?.date;
  const weekly = exps.find((e) => {
    const d = new Date(e.date + "T00:00:00Z").getUTCDay();
    return d === 5;
  })?.date;
  const monthly = exps.find((e) => {
    const dt = new Date(e.date + "T00:00:00Z");
    return dt.getUTCDay() === 5 && dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21;
  })?.date;

  const current = expiration ?? data.expiration;
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-xs uppercase tracking-wider text-muted-foreground">
          Expiration
        </span>
        {nearest && (
          <Chip active={current === nearest} onClick={() => setExpiration(nearest)}>
            Nearest
          </Chip>
        )}
        {weekly && (
          <Chip active={current === weekly} onClick={() => setExpiration(weekly)}>
            Weekly
          </Chip>
        )}
        {monthly && (
          <Chip active={current === monthly} onClick={() => setExpiration(monthly)}>
            Monthly
          </Chip>
        )}
        <select
          value={current}
          onChange={(e) => setExpiration(e.target.value)}
          className="ml-auto rounded-md border border-input bg-input/40 px-2 py-1 text-sm"
        >
          {exps.map((e) => (
            <option key={e.date} value={e.date}>
              {e.date}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function Chip({
  children,
  active,
  onClick,
}: {
  children: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md border px-2 py-1 text-xs transition ${
        active
          ? "border-primary bg-primary/15 text-primary"
          : "border-border bg-secondary text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function LevelCard({
  label,
  row,
  price,
  tone,
  onDetail,
  fallback,
}: {
  label: string;
  row: ScoredRow | null;
  price: number;
  tone: "bull" | "bear" | "magnet";
  onDetail?: () => void;
  fallback?: string;
}) {
  const toneClass =
    tone === "bull" ? "text-bull" : tone === "bear" ? "text-bear" : "text-magnet";
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center justify-between">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {label}
        </div>
        {row && onDetail && (
          <button
            onClick={onDetail}
            className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
          >
            Details
          </button>
        )}
      </div>
      <div className={`mt-1 font-mono text-2xl font-semibold ${toneClass}`}>
        {row ? fmt(row.strike) : (fallback ?? "—")}
      </div>
      {row && (
        <>
          <div className="mt-0.5 font-mono text-xs text-muted-foreground">
            {pct(price, row.strike)} · Strength {row.strength.toFixed(1)}/10
          </div>
          {row.tags.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {row.tags.map((t) => (
                <span key={t} className="rounded bg-magnet/15 px-1.5 py-0.5 text-[9px] text-magnet">
                  {t}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function KeyLevels({
  data,
  levels,
  onSave,
  saving,
  onDetail,
}: {
  data: OptionsData;
  levels: Levels;
  onSave: () => void;
  saving: boolean;
  onDetail: (kind: LevelKind, row: ScoredRow) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between">
        <div>
          <div className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
            {data.ticker} · {data.expiration}
          </div>
          <div className="font-mono text-4xl font-semibold">${fmt(data.price)}</div>
        </div>
        <button
          onClick={onSave}
          disabled={saving}
          className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save snapshot"}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <LevelCard
          label="Call Wall"
          row={levels.callWall}
          price={data.price}
          tone="bear"
          onDetail={levels.callWall ? () => onDetail("call", levels.callWall!) : undefined}
        />
        <LevelCard
          label="Put Wall"
          row={levels.putWall}
          price={data.price}
          tone="bull"
          onDetail={levels.putWall ? () => onDetail("put", levels.putWall!) : undefined}
        />
        <LevelCard
          label="Magnet"
          row={levels.magnet}
          price={data.price}
          tone="magnet"
          onDetail={levels.magnet ? () => onDetail("magnet", levels.magnet!) : undefined}
        />
        <LevelCard
          label="Est. Gamma Wall"
          row={data.gammaAvailable ? levels.gammaWall : null}
          price={data.price}
          tone="bear"
          fallback={data.gammaAvailable ? "—" : "N/A"}
          onDetail={
            data.gammaAvailable && levels.gammaWall
              ? () => onDetail("gamma", levels.gammaWall!)
              : undefined
          }
        />
      </div>
    </div>
  );
}

function SummaryCard({ data, levels }: { data: OptionsData; levels: Levels }) {
  const bias = useMemo(() => computeBias(data.price, levels), [data.price, levels]);
  const toneClass =
    bias.label === "Bullish"
      ? "text-bull"
      : bias.label === "Bearish"
        ? "text-bear"
        : "text-magnet";
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4 font-mono text-sm">
      <div>
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Summary</div>
        <div className="mt-1 text-lg font-semibold">
          {data.ticker} ${fmt(data.price)}
        </div>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-bull">Support</div>
        <ul className="mt-1 space-y-0.5">
          {levels.putWall && (
            <li>
              <span className="text-bull">${fmt(levels.putWall.strike)}</span>{" "}
              <span className="text-muted-foreground">
                Put Wall · {levels.putWall.strength.toFixed(1)}/10
              </span>
            </li>
          )}
          {levels.supports[1] && (
            <li>
              <span className="text-bull">${fmt(levels.supports[1].strike)}</span>{" "}
              <span className="text-muted-foreground">secondary support</span>
            </li>
          )}
          {!levels.putWall && (
            <li className="text-muted-foreground">No put OI below price in range</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-bear">Resistance</div>
        <ul className="mt-1 space-y-0.5">
          {levels.callWall && (
            <li>
              <span className="text-bear">${fmt(levels.callWall.strike)}</span>{" "}
              <span className="text-muted-foreground">
                Call Wall · {levels.callWall.strength.toFixed(1)}/10
              </span>
            </li>
          )}
          {levels.resistances[1] && (
            <li>
              <span className="text-bear">${fmt(levels.resistances[1].strike)}</span>{" "}
              <span className="text-muted-foreground">secondary resistance</span>
            </li>
          )}
          {!levels.callWall && (
            <li className="text-muted-foreground">No call OI above price in range</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-magnet">Magnet</div>
        <ul className="mt-1">
          {levels.magnet ? (
            <li>
              <span className="text-magnet">${fmt(levels.magnet.strike)}</span>{" "}
              <span className="text-muted-foreground">
                · {levels.magnet.strength.toFixed(1)}/10
              </span>
            </li>
          ) : (
            <li className="text-muted-foreground">—</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Bias</div>
        <div className={`mt-1 text-lg font-semibold ${toneClass}`}>{bias.label}</div>
        <div className="mt-1 text-xs font-normal text-muted-foreground">{bias.reason}</div>
      </div>
    </div>
  );
}

function TopLevelsTable({ price, levels }: { price: number; levels: Levels }) {
  const Row = ({ r, tone }: { r: ScoredRow; tone: "bull" | "bear" }) => (
    <tr className="border-t border-border/50">
      <td className={`py-1 ${tone === "bull" ? "text-bull" : "text-bear"}`}>
        ${fmt(r.strike)}
      </td>
      <td className="py-1 text-right">{r.strength.toFixed(1)}</td>
      <td className="py-1 text-right text-muted-foreground">{pct(price, r.strike)}</td>
    </tr>
  );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-lg border border-border bg-card p-3">
        <h3 className="mb-2 text-sm font-semibold text-bull">Support Levels</h3>
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Strike</th>
              <th className="text-right">Strength</th>
              <th className="text-right">Distance</th>
            </tr>
          </thead>
          <tbody>
            {levels.supports.map((r) => <Row key={r.strike} r={r} tone="bull" />)}
            {levels.supports.length === 0 && (
              <tr><td colSpan={3} className="py-3 text-center text-muted-foreground">None</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="rounded-lg border border-border bg-card p-3">
        <h3 className="mb-2 text-sm font-semibold text-bear">Resistance Levels</h3>
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Strike</th>
              <th className="text-right">Strength</th>
              <th className="text-right">Distance</th>
            </tr>
          </thead>
          <tbody>
            {levels.resistances.map((r) => <Row key={r.strike} r={r} tone="bear" />)}
            {levels.resistances.length === 0 && (
              <tr><td colSpan={3} className="py-3 text-center text-muted-foreground">None</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StrikeChart({ data, levels }: { data: OptionsData; levels: Levels }) {
  const rows = levels.visible;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.callOI, r.putOI)));
  const priceRowIdx = (() => {
    for (let i = 0; i < rows.length - 1; i++) {
      if (rows[i].strike >= data.price && rows[i + 1].strike < data.price) return i + 1;
    }
    if (rows.length && rows[0].strike < data.price) return 0;
    return rows.length;
  })();

  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Strike Map</h2>
        <div className="flex gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
          <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bull" /> Put OI</span>
          <span className="flex items-center gap-1"><span className="h-2 w-3 bg-bear" /> Call OI</span>
          <span className="flex items-center gap-1"><span className="h-2 w-3 bg-primary" /> Price</span>
        </div>
      </div>
      <div className="font-mono text-xs">
        {rows.map((r, idx) => {
          const cw = (r.callOI / max) * 100;
          const pw = (r.putOI / max) * 100;
          const tip =
            `Strike ${r.strike}\n` +
            `Distance ${r.distPct >= 0 ? "+" : ""}${r.distPct.toFixed(2)}%\n` +
            `Call OI ${r.callOI.toLocaleString()} · Put OI ${r.putOI.toLocaleString()}\n` +
            `Total OI ${r.totalOI.toLocaleString()}\n` +
            `Gamma Score ${r.combinedGammaScore.toFixed(2)}\n` +
            `Strength ${r.strength.toFixed(1)}/10 · Confluence ${r.confluence.toFixed(1)}/10` +
            (r.tags.length ? `\nTags: ${r.tags.join(", ")}` : "");
          return (
            <div key={r.strike}>
              {idx === priceRowIdx && <PriceLine price={data.price} />}
              <div
                className="grid grid-cols-[1fr_56px_1fr] items-center gap-2 py-1 hover:bg-secondary/30"
                title={tip}
              >
                <div className="flex h-4 justify-end">
                  <div className="h-full bg-bull" style={{ width: `${pw}%` }} />
                </div>
                <div className="flex items-center justify-center">
                  <span className="tabular-nums">{r.strike}</span>
                </div>
                <div className="flex h-4">
                  <div className="h-full bg-bear" style={{ width: `${cw}%` }} />
                </div>
              </div>
              {r.tags.length > 0 && (
                <div className="flex flex-wrap justify-center gap-1 pb-1">
                  {r.tags.map((t) => (
                    <span key={t} className="rounded bg-magnet/20 px-1.5 text-[10px] text-magnet">
                      {t} @ {r.strike}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {priceRowIdx === rows.length && <PriceLine price={data.price} />}
        {rows.length === 0 && (
          <div className="py-6 text-center text-muted-foreground">
            No strikes in selected range.
          </div>
        )}
      </div>
    </div>
  );
}

function PriceLine({ price }: { price: number }) {
  return (
    <div className="my-1 flex items-center gap-2">
      <div className="h-px flex-1 bg-primary" />
      <span className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
        PRICE ${fmt(price)}
      </span>
      <div className="h-px flex-1 bg-primary" />
    </div>
  );
}

function RawDataTable({ rows, price }: { rows: ScoredRow[]; price: number }) {
  const sorted = rows.slice().sort((a, b) => b.strike - a.strike);
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <h3 className="mb-2 text-sm font-semibold">Raw Data (validate vs Yahoo Finance)</h3>
      <div className="overflow-x-auto">
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Strike</th>
              <th className="text-right">Dist %</th>
              <th className="text-right">Call OI</th>
              <th className="text-right">Put OI</th>
              <th className="text-right">Total OI</th>
              <th className="text-right">Call Vol</th>
              <th className="text-right">Put Vol</th>
              <th className="text-right">Est. γ</th>
              <th className="text-right">Strength</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.strike}
                className={`border-t border-border/40 ${
                  Math.abs(r.strike - price) < 0.01 ? "bg-primary/10" : ""
                }`}
              >
                <td className="py-1">{r.strike}</td>
                <td className="py-1 text-right text-muted-foreground">
                  {pct(price, r.strike)}
                </td>
                <td className="py-1 text-right text-bear">{fmtInt(r.callOI)}</td>
                <td className="py-1 text-right text-bull">{fmtInt(r.putOI)}</td>
                <td className="py-1 text-right">{fmtInt(r.totalOI)}</td>
                <td className="py-1 text-right text-muted-foreground">{fmtInt(r.callVol)}</td>
                <td className="py-1 text-right text-muted-foreground">{fmtInt(r.putVol)}</td>
                <td className="py-1 text-right">{r.combinedGammaScore.toFixed(2)}</td>
                <td className="py-1 text-right">{r.strength.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Snapshots({ rows }: { rows: any[] }) {
  const [range, setRange] = useState<"1d" | "7d" | "30d">("7d");
  const filtered = useMemo(() => {
    const cutoff =
      Date.now() - (range === "1d" ? 1 : range === "7d" ? 7 : 30) * 24 * 3600 * 1000;
    return rows.filter((r) => new Date(r.created_at).getTime() >= cutoff);
  }, [rows, range]);
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold">Historical Snapshots</h3>
        <div className="flex gap-1">
          {(["1d", "7d", "30d"] as const).map((r) => (
            <Chip key={r} active={range === r} onClick={() => setRange(r)}>
              {r === "1d" ? "Yesterday" : r === "7d" ? "Last week" : "Last month"}
            </Chip>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full font-mono text-xs">
          <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="text-left">Time</th>
              <th className="text-left">Exp</th>
              <th className="text-right">Price</th>
              <th className="text-right">Call Wall</th>
              <th className="text-right">Put Wall</th>
              <th className="text-right">Magnet</th>
              <th className="text-right">γ Wall</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id} className="border-t border-border/50">
                <td className="py-1">{new Date(r.created_at).toLocaleString()}</td>
                <td className="py-1">{r.expiration}</td>
                <td className="py-1 text-right">{fmt(r.current_price)}</td>
                <td className="py-1 text-right text-bear">{fmt(r.call_wall)}</td>
                <td className="py-1 text-right text-bull">{fmt(r.put_wall)}</td>
                <td className="py-1 text-right text-magnet">{fmt(r.oi_magnet)}</td>
                <td className="py-1 text-right">{fmt(r.gamma_wall)}</td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="py-4 text-center text-muted-foreground">
                  No snapshots in this range. Save one with the button above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
