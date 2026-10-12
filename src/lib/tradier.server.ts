// Server-only Tradier fetcher. Returns data shaped like Yahoo's v7 options
// response so the existing chain builder and Net GEX math stay unchanged.
const BASE = "https://api.tradier.com/v1";

const arr = <T,>(v: T | T[] | null | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

async function tget(path: string, token: string): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Tradier ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

function ctSessionState(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const wd = g("weekday");
  if (wd === "Sat" || wd === "Sun") return "CLOSED";
  const m = (parseInt(g("hour"), 10) % 24) * 60 + parseInt(g("minute"), 10);
  if (m >= 180 && m < 510) return "PRE";
  if (m >= 510 && m < 900) return "REGULAR";
  if (m >= 900 && m < 1140) return "POST";
  return "CLOSED";
}

const unixOf = (d: string) => Math.floor(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000);

function mapOption(o: any) {
  const iv = o?.greeks?.mid_iv || o?.greeks?.smv_vol || 0;
  return {
    strike: o.strike,
    openInterest: o.open_interest ?? 0,
    volume: o.volume ?? 0,
    impliedVolatility: typeof iv === "number" ? iv : 0,
    bid: o.bid, ask: o.ask, lastPrice: o.last,
  };
}

/** Returns { first, second } in Yahoo optionChain shape. */
export async function fetchTradierYahooShape(ticker: string, token: string, expiration?: string) {
  const [q, e] = await Promise.all([
    tget(`/markets/quotes?symbols=${encodeURIComponent(ticker)}`, token),
    tget(`/markets/options/expirations?symbol=${encodeURIComponent(ticker)}&includeAllRoots=true`, token),
  ]);
  const quote = arr(q?.quotes?.quote)[0];
  if (!quote) throw new Error("Tradier: no quote");
  const dates: string[] = arr(e?.expirations?.date);
  if (!dates.length) throw new Error("Tradier: no expirations");
  const target = expiration && dates.includes(expiration) ? expiration : dates[0];
  const c = await tget(
    `/markets/options/chains?symbol=${encodeURIComponent(ticker)}&expiration=${target}&greeks=true`, token,
  );
  const opts = arr(c?.options?.option);
  const state = ctSessionState();
  const last = typeof quote.last === "number" ? quote.last : quote.prevclose;
  const build = (withChain: boolean) => ({
    optionChain: {
      result: [{
        quote: {
          regularMarketPrice: state === "PRE" ? quote.prevclose ?? last : last,
          regularMarketPreviousClose: quote.prevclose,
          preMarketPrice: state === "PRE" ? last : null,
          postMarketPrice: state === "POST" ? last : null,
          marketState: state,
        },
        expirationDates: dates.map(unixOf),
        options: withChain ? [{
          calls: opts.filter((o: any) => o.option_type === "call").map(mapOption),
          puts: opts.filter((o: any) => o.option_type === "put").map(mapOption),
        }] : [],
      }],
    },
  });
  const isFirst = target === dates[0];
  return { first: build(isFirst), second: isFirst ? null : build(true) };
}
