import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchOptions, type OptionsData } from "@/lib/options.functions";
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

function Dashboard() {
  const [ticker, setTicker] = useState("SPY");
  const [input, setInput] = useState("SPY");
  const [expiration, setExpiration] = useState<string | undefined>(undefined);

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

  const save = useMutation({
    mutationFn: async (d: OptionsData) =>
      saveFn({
        data: {
          ticker: d.ticker,
          expiration: d.expiration,
          current_price: d.price,
          call_wall: d.callWall,
          put_wall: d.putWall,
          oi_magnet: d.oiMagnet,
          gamma_wall: d.gammaWall,
          gamma_magnet: d.gammaMagnet,
        },
      }),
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

  const data = query.data;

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
        <ExpirationBar
          data={data}
          expiration={expiration}
          setExpiration={setExpiration}
        />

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

        {data && (
          <>
            {data.cached && data.cachedAt && (
              <div className="rounded-md border border-magnet/30 bg-magnet/10 px-3 py-2 text-xs text-magnet">
                Showing cached data from {new Date(data.cachedAt).toLocaleTimeString()} (Yahoo
                Finance rate-limited or throttled).
              </div>
            )}
            <KeyLevels data={data} onSave={() => save.mutate(data)} saving={save.isPending} />
            <Summary data={data} />
            <StrikeChart data={data} />
            <div className="grid gap-4 lg:grid-cols-2">
              <LevelsTable
                title="Top 5 Resistance (Call OI)"
                color="bear"
                rows={data.topResistances}
                price={data.price}
              />
              <LevelsTable
                title="Top 5 Support (Put OI)"
                color="bull"
                rows={data.topSupports}
                price={data.price}
              />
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
    return d === 5; // Friday
  })?.date;
  // Third-friday of next month as "monthly"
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
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className={`mt-1 font-mono text-2xl font-semibold ${toneClass}`}>{value}</div>
      {sub && <div className="mt-0.5 font-mono text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function KeyLevels({
  data,
  onSave,
  saving,
}: {
  data: OptionsData;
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
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat
          label="Call Wall"
          value={fmt(data.callWall, 2)}
          sub={pct(data.price, data.callWall)}
          tone="bear"
        />
        <Stat
          label="Put Wall"
          value={fmt(data.putWall, 2)}
          sub={pct(data.price, data.putWall)}
          tone="bull"
        />
        <Stat
          label="OI Magnet"
          value={fmt(data.oiMagnet, 2)}
          sub={pct(data.price, data.oiMagnet)}
          tone="magnet"
        />
        <Stat
          label="Est. Gamma Wall"
          value={data.gammaAvailable ? fmt(data.gammaWall, 2) : "N/A"}
          sub={data.gammaAvailable ? pct(data.price, data.gammaWall) : "IV unavailable"}
          tone="bear"
        />
        <Stat
          label="Est. Gamma Magnet"
          value={data.gammaAvailable ? fmt(data.gammaMagnet, 2) : "N/A"}
          sub={data.gammaAvailable ? pct(data.price, data.gammaMagnet) : "IV unavailable"}
          tone="magnet"
        />
      </div>
    </div>
  );
}

function Summary({ data }: { data: OptionsData }) {
  const txt = useMemo(() => {
    const parts: string[] = [];
    parts.push(`${data.ticker} is trading at ${fmt(data.price)}.`);
    if (data.callWall != null)
      parts.push(
        `Major resistance is near ${fmt(data.callWall)} based on call open interest.`,
      );
    if (data.putWall != null)
      parts.push(
        `Major support is near ${fmt(data.putWall)} based on put open interest.`,
      );
    if (data.oiMagnet != null)
      parts.push(`The strongest magnet zone is ${fmt(data.oiMagnet)}.`);
    if (!data.gammaAvailable)
      parts.push("Gamma estimate unavailable for this expiration.");
    return parts.join(" ");
  }, [data]);
  return (
    <div className="rounded-lg border border-border bg-card p-4 text-sm leading-relaxed">
      {txt}
    </div>
  );
}

function StrikeChart({ data }: { data: OptionsData }) {
  // Filter to a band around price
  const band = data.strikes.filter(
    (s) => Math.abs(s.strike - data.price) / data.price < 0.15,
  );
  const rows = (band.length ? band : data.strikes).slice().sort((a, b) => b.strike - a.strike);
  const max = Math.max(1, ...rows.map((r) => Math.max(r.callOI, r.putOI)));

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
            <span className="h-2 w-3 bg-magnet" /> Wall / Magnet
          </span>
        </div>
      </div>
      <div className="space-y-0.5 font-mono text-xs">
        {rows.map((r) => {
          const cw = (r.callOI / max) * 100;
          const pw = (r.putOI / max) * 100;
          const isMagnet = r.strike === data.oiMagnet;
          const isCallWall = r.strike === data.callWall;
          const isPutWall = r.strike === data.putWall;
          const isPrice =
            data.strikes.length > 0 &&
            Math.abs(r.strike - data.price) ===
              Math.min(
                ...data.strikes.map((s) => Math.abs(s.strike - data.price)),
              );
          const label: string[] = [];
          if (isCallWall) label.push("Call Wall");
          if (isPutWall) label.push("Put Wall");
          if (isMagnet) label.push("OI Magnet");
          if (r.strike === data.gammaWall) label.push("γ Wall");
          return (
            <div
              key={r.strike}
              className={`grid grid-cols-[60px_1fr_1fr_140px] items-center gap-2 rounded px-1 py-0.5 ${
                isPrice ? "bg-primary/10" : ""
              }`}
            >
              <div className="text-right tabular-nums">{r.strike}</div>
              <div className="flex h-4 justify-end bg-grid/40">
                <div
                  className="h-full bg-bull"
                  style={{ width: `${pw}%` }}
                  title={`Put OI ${r.putOI}`}
                />
              </div>
              <div className="flex h-4 bg-grid/40">
                <div
                  className="h-full bg-bear"
                  style={{ width: `${cw}%` }}
                  title={`Call OI ${r.callOI}`}
                />
              </div>
              <div className="flex items-center gap-1 truncate text-[10px]">
                {isPrice && (
                  <span className="rounded bg-foreground px-1 text-background">
                    PRICE
                  </span>
                )}
                {label.map((l) => (
                  <span
                    key={l}
                    className="rounded bg-magnet/20 px-1 text-magnet"
                  >
                    {l}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LevelsTable({
  title,
  rows,
  price,
  color,
}: {
  title: string;
  rows: { strike: number; oi: number }[];
  price: number;
  color: "bull" | "bear";
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <table className="w-full font-mono text-xs">
        <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
          <tr>
            <th className="text-left">Strike</th>
            <th className="text-right">Open Interest</th>
            <th className="text-right">Distance</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.strike} className="border-t border-border/50">
              <td className={`py-1 ${color === "bull" ? "text-bull" : "text-bear"}`}>
                ${fmt(r.strike)}
              </td>
              <td className="py-1 text-right tabular-nums">{r.oi.toLocaleString()}</td>
              <td className="py-1 text-right text-muted-foreground">
                {pct(price, r.strike)}
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={3} className="py-4 text-center text-muted-foreground">
                No data
              </td>
            </tr>
          )}
        </tbody>
      </table>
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
              <th className="text-right">OI Magnet</th>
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
