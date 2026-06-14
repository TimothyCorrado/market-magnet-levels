import { createServerFn } from "@tanstack/react-start";

export type HistOutcome = {
  open: number;
  high: number;
  low: number;
  close: number;
  touchedMagnet: boolean | null;
  movedUpFirst: boolean | null; // first directional move beyond threshold
  maxUpPct: number;
  maxDownPct: number;
  movePctToMagnet: number | null; // signed % from snap price to magnet
  adversePctBeforeTouch: number | null; // worst opposite move before touching magnet
};

export type HistSnap = {
  id: string;
  date: string;
  created_at: string;
  current_price: number;
  call_wall: number | null;
  put_wall: number | null;
  oi_magnet: number | null;
  gamma_wall: number | null;
  outcome: HistOutcome | null;
};

const UA = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/json,text/plain,*/*",
};

type Bar = { t: number; o: number; h: number; l: number; c: number };

async function fetchIntraday(ticker: string): Promise<Bar[]> {
  const now = Math.floor(Date.now() / 1000);
  const period1 = now - 59 * 24 * 3600;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker,
  )}?interval=5m&period1=${period1}&period2=${now}&includePrePost=false`;
  try {
    const res = await fetch(url, { headers: UA });
    if (!res.ok) return [];
    const j: any = await res.json();
    const r = j?.chart?.result?.[0];
    const ts: number[] = r?.timestamp ?? [];
    const q = r?.indicators?.quote?.[0] ?? {};
    const o: (number | null)[] = q.open ?? [];
    const h: (number | null)[] = q.high ?? [];
    const l: (number | null)[] = q.low ?? [];
    const c: (number | null)[] = q.close ?? [];
    const out: Bar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const hi = h[i], lo = l[i];
      if (hi == null || lo == null) continue;
      out.push({
        t: ts[i],
        o: o[i] ?? lo,
        h: hi,
        l: lo,
        c: c[i] ?? lo,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function outcomeFor(snap: any, bars: Bar[]): HistOutcome | null {
  const snapTs = Math.floor(new Date(snap.created_at).getTime() / 1000);
  // Session window: until end of US trading day for that snapshot (~8h cap)
  const endTs = snapTs + 8 * 3600;
  const seg = bars.filter((b) => b.t >= snapTs && b.t <= endTs);
  if (!seg.length) return null;
  const px = snap.current_price as number;
  const high = Math.max(...seg.map((b) => b.h));
  const low = Math.min(...seg.map((b) => b.l));
  const open = seg[0].o;
  const close = seg[seg.length - 1].c;

  const thresh = px * 0.0015; // 0.15% trigger
  let movedUpFirst: boolean | null = null;
  for (const b of seg) {
    if (b.h >= px + thresh) {
      movedUpFirst = true;
      break;
    }
    if (b.l <= px - thresh) {
      movedUpFirst = false;
      break;
    }
  }

  const magnet = snap.oi_magnet as number | null;
  let touchedMagnet: boolean | null = null;
  let movePctToMagnet: number | null = null;
  let adversePctBeforeTouch: number | null = null;
  if (magnet != null && px > 0) {
    touchedMagnet = false;
    const magnetAbove = magnet > px;
    let adverse = 0;
    for (const b of seg) {
      if (b.l <= magnet && magnet <= b.h) {
        touchedMagnet = true;
        movePctToMagnet = ((magnet - px) / px) * 100;
        adversePctBeforeTouch = adverse;
        break;
      }
      const adv = magnetAbove
        ? ((px - b.l) / px) * 100
        : ((b.h - px) / px) * 100;
      if (adv > adverse) adverse = adv;
    }
  }

  return {
    open,
    high,
    low,
    close,
    touchedMagnet,
    movedUpFirst,
    maxUpPct: px > 0 ? ((high - px) / px) * 100 : 0,
    maxDownPct: px > 0 ? ((px - low) / px) * 100 : 0,
    movePctToMagnet,
    adversePctBeforeTouch,
  };
}

export const fetchHistory = createServerFn({ method: "GET" })
  .inputValidator((d: { ticker: string }) => ({ ticker: d.ticker.toUpperCase().trim() }))
  .handler(async ({ data }): Promise<HistSnap[]> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("snapshots" as any)
      .select("*")
      .eq("ticker", data.ticker)
      .order("created_at", { ascending: false })
      .limit(120);
    const snaps = (rows ?? []) as any[];
    if (!snaps.length) return [];

    const bars = await fetchIntraday(data.ticker);

    return snaps.map((s) => ({
      id: s.id,
      date: String(s.created_at).slice(0, 10),
      created_at: s.created_at,
      current_price: s.current_price,
      call_wall: s.call_wall,
      put_wall: s.put_wall,
      oi_magnet: s.oi_magnet,
      gamma_wall: s.gamma_wall,
      outcome: outcomeFor(s, bars),
    }));
  });
