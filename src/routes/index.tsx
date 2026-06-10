import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData, type StrikeRow } from "@/lib/options.functions";
import { saveSnapshot, listSnapshots } from "@/lib/snapshots.functions";
import { toast } from "sonner";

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

function fmt(n: number | null | undefined, d = 2) {
  if (n == null || !isFinite(n as number)) return "—";
  return Number(n).toLocaleString(undefined, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

function pct(price: number, strike: number | null) {
  if (strike == null) return "";
  const v = ((strike - price) / price) * 100;
  const s = v >= 0 ? "+" : "";
  return `${s}${v.toFixed(2)}%`;
}

type Levels = {
  callWall: number | null;
  putWall: number | null;
  magnet: number | null;
  gammaWall: number | null;
  secondaryResistance: number | null;
  secondarySupport: number | null;
  visible: StrikeRow[];
};

function computeLevels(data: OptionsData, rangePct: number): Levels {
  const lo = data.price * (1 - rangePct);
  const hi = data.price * (1 + rangePct);
  const band = data.strikes.filter((s) => s.strike >= lo && s.strike <= hi);
  const pool = band.length ? band : data.strikes;

  const above = pool.filter((s) => s.strike > data.price);
  const below = pool.filter((s) => s.strike < data.price);

  const sortedCalls = above.slice().sort((a, b) => b.callOI - a.callOI);
  const sortedPuts = below.slice().sort((a, b) => b.putOI - a.putOI);
  const sortedMagnet = pool.slice().sort((a, b) => b.totalOI - a.totalOI);
  const sortedGamma = above.slice().sort((a, b) => b.callGammaScore - a.callGammaScore);

  // Visible: top 15 nearest to price
  const visible = pool
    .slice()
    .sort((a, b) => Math.abs(a.strike - data.price) - Math.abs(b.strike - data.price))
    .slice(0, 15)
    .sort((a, b) => b.strike - a.strike);

  return {
    callWall: sortedCalls[0]?.strike ?? null,
    putWall: sortedPuts[0]?.strike ?? null,
    magnet: sortedMagnet[0]?.strike ?? null,
    gammaWall: sortedGamma[0]?.callGammaScore ? sortedGamma[0].strike : null,
    secondaryResistance: sortedCalls[1]?.strike ?? null,
    secondarySupport: sortedPuts[1]?.strike ?? null,
    visible,
  };
}

function Dashboard() {
  const [ticker, setTicker] = useState("SPY");
  const [input, setInput] = useState("SPY");
  const [expiration, setExpiration] = useState<string | undefined>(undefined);
  const [range, setRange] = useState<RangeKey>("normal");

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
          call_wall: levels.callWall,
          put_wall: levels.putWall,
          oi_magnet: levels.magnet,
          gamma_wall: levels.gammaWall,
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
            {data.cached && data.cachedAt && (
              <div className="rounded-md border border-magnet/30 bg-magnet/10 px-3 py-2 text-xs text-magnet">
                Showing cached data from {new Date(data.cachedAt).toLocaleTimeString()} (Yahoo
                Finance rate-limited or throttled).
              </div>
            )}
            <KeyLevels
              data={data}
              levels={levels}
              onSave={() => save.mutate()}
              saving={save.isPending}
            />
            <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
              <SummaryCard data={data} levels={levels} />
              <StrikeChart data={data} levels={levels} />
            </div>
            <Snapshots rows={snapshots.data ?? []} />
          </>
        )}
      </main>

      <footer className="border-t border-border py-6 text-center text-xs text-muted-foreground">
        Data: Yahoo Finance. Gamma is an estimate from implied volatility — not true dealer GEX.
      </footer>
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

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "bull" | "bear" | "magnet" | "primary";
}) {
  const toneClass =
    tone === "bull"
      ? "text-bull"
      : tone === "bear"
        ? "text-bear"
        : tone === "magnet"
          ? "text-magnet"
          : "text-primary";
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`mt-1 font-mono text-2xl font-semibold ${toneClass}`}>{value}</div>
      {sub && <div className="mt-0.5 font-mono text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function KeyLevels({
  data,
  levels,
  onSave,
  saving,
}: {
  data: OptionsData;
  levels: Levels;
  onSave: () => void;
  saving: boolean;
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
        <Stat
          label="Call Wall"
          value={fmt(levels.callWall, 2)}
          sub={pct(data.price, levels.callWall)}
          tone="bear"
        />
        <Stat
          label="Put Wall"
          value={fmt(levels.putWall, 2)}
          sub={pct(data.price, levels.putWall)}
          tone="bull"
        />
        <Stat
          label="Magnet"
          value={fmt(levels.magnet, 2)}
          sub={pct(data.price, levels.magnet)}
          tone="magnet"
        />
        <Stat
          label="Est. Gamma Wall"
          value={data.gammaAvailable && levels.gammaWall ? fmt(levels.gammaWall, 2) : "N/A"}
          sub={
            data.gammaAvailable && levels.gammaWall
              ? pct(data.price, levels.gammaWall)
              : "IV unavailable"
          }
          tone="bear"
        />
      </div>
    </div>
  );
}

function SummaryCard({ data, levels }: { data: OptionsData; levels: Levels }) {
  const bias = useMemo(() => {
    const { callWall, putWall, magnet } = levels;
    const p = data.price;
    if (callWall && p >= callWall) return { label: "Bearish", tone: "text-bear" };
    if (putWall && p <= putWall) return { label: "Bullish", tone: "text-bull" };
    if (magnet) {
      if (p > magnet * 1.002) return { label: "Bullish", tone: "text-bull" };
      if (p < magnet * 0.998) return { label: "Bearish", tone: "text-bear" };
    }
    return { label: "Neutral", tone: "text-magnet" };
  }, [data.price, levels]);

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
          {levels.putWall != null && (
            <li>
              <span className="text-bull">${fmt(levels.putWall)}</span>{" "}
              <span className="text-muted-foreground">Put Wall</span>
            </li>
          )}
          {levels.secondarySupport != null && (
            <li>
              <span className="text-bull">${fmt(levels.secondarySupport)}</span>{" "}
              <span className="text-muted-foreground">secondary support</span>
            </li>
          )}
          {levels.putWall == null && (
            <li className="text-muted-foreground">No put OI below price in range</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-bear">Resistance</div>
        <ul className="mt-1 space-y-0.5">
          {levels.callWall != null && (
            <li>
              <span className="text-bear">${fmt(levels.callWall)}</span>{" "}
              <span className="text-muted-foreground">Call Wall</span>
            </li>
          )}
          {levels.secondaryResistance != null && (
            <li>
              <span className="text-bear">${fmt(levels.secondaryResistance)}</span>{" "}
              <span className="text-muted-foreground">secondary resistance</span>
            </li>
          )}
          {levels.callWall == null && (
            <li className="text-muted-foreground">No call OI above price in range</li>
          )}
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-magnet">Magnet</div>
        <ul className="mt-1">
          <li>
            <span className="text-magnet">${fmt(levels.magnet)}</span>
          </li>
        </ul>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wider text-muted-foreground">Bias</div>
        <div className={`mt-1 text-lg font-semibold ${bias.tone}`}>{bias.label}</div>
      </div>
    </div>
  );
}

function StrikeChart({ data, levels }: { data: OptionsData; levels: Levels }) {
  const rows = levels.visible;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.callOI, r.putOI)));
  // Price row insertion marker
  const priceRowIdx = (() => {
    for (let i = 0; i < rows.length - 1; i++) {
      if (rows[i].strike >= data.price && rows[i + 1].strike < data.price) return i + 1;
    }
    if (rows.length && rows[0].strike < data.price) return 0;
    return rows.length;
  })();

  function tag(strike: number) {
    const t: string[] = [];
    if (strike === levels.callWall) t.push("Call Wall");
    if (strike === levels.putWall) t.push("Put Wall");
    if (strike === levels.magnet) t.push("Magnet");
    if (strike === levels.gammaWall) t.push("γ Wall");
    return t;
  }

  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Strike Map</h2>
        <div className="flex gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
          <span className="flex items-center gap-1">
            <span className="h-2 w-3 bg-bull" /> Put OI
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-3 bg-bear" /> Call OI
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-3 bg-primary" /> Price
          </span>
        </div>
      </div>
      <div className="font-mono text-xs">
        {rows.map((r, idx) => {
          const cw = (r.callOI / max) * 100;
          const pw = (r.putOI / max) * 100;
          const tags = tag(r.strike);
          return (
            <div key={r.strike}>
              {idx === priceRowIdx && <PriceLine price={data.price} />}
              <div className="grid grid-cols-[1fr_56px_1fr] items-center gap-2 py-1">
                <div className="flex h-4 justify-end">
                  <div
                    className="h-full bg-bull"
                    style={{ width: `${pw}%` }}
                    title={`Put OI ${r.putOI.toLocaleString()}`}
                  />
                </div>
                <div className="flex items-center justify-center gap-1">
                  <span className="tabular-nums">{r.strike}</span>
                </div>
                <div className="flex h-4">
                  <div
                    className="h-full bg-bear"
                    style={{ width: `${cw}%` }}
                    title={`Call OI ${r.callOI.toLocaleString()}`}
                  />
                </div>
              </div>
              {tags.length > 0 && (
                <div className="flex flex-wrap justify-center gap-1 pb-1">
                  {tags.map((t) => (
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
