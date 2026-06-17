import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { fetchSpotPrice } from "@/lib/options.functions";

export type LivePricePoint = { t: number; p: number };
export type LivePriceStatus = "idle" | "live" | "cached" | "error";

export type LivePrice = {
  price: number | null;
  lastUpdate: number | null;
  status: LivePriceStatus;
  series: LivePricePoint[];
  seriesVersion: number;
};

// Polls a lightweight spot-price endpoint every 10s during market hours,
// 60s otherwise. Keeps an in-memory intraday series — never writes to DB.
export function useLivePrice(ticker: string, marketOpen: boolean): LivePrice {
  const fetchFn = useServerFn(fetchSpotPrice);
  const [price, setPrice] = useState<number | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [status, setStatus] = useState<LivePriceStatus>("idle");
  const [seriesVersion, setSeriesVersion] = useState(0);
  const seriesRef = useRef<LivePricePoint[]>([]);
  const cachedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!ticker) return;
    let cancelled = false;
    seriesRef.current = [];
    cachedRef.current = null;
    setPrice(null);
    setLastUpdate(null);
    setStatus("idle");

    async function tick() {
      try {
        const r: any = await fetchFn({ data: { ticker } });
        if (cancelled) return;
        const p = typeof r?.price === "number" ? r.price : NaN;
        if (!isFinite(p)) throw new Error("Bad price");
        cachedRef.current = p;
        setPrice(p);
        setLastUpdate(Date.now());
        setStatus(r?.stale ? "cached" : "live");
        // cap series to ~last 1000 points
        const next = seriesRef.current.slice(-999);
        next.push({ t: Date.now(), p });
        seriesRef.current = next;
        setSeriesVersion((v) => v + 1);
      } catch {
        if (cancelled) return;
        setStatus(cachedRef.current != null ? "cached" : "error");
      }
    }

    tick();
    const interval = marketOpen ? 10_000 : 60_000;
    const id = setInterval(tick, interval);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [ticker, marketOpen, fetchFn]);

  return {
    price,
    lastUpdate,
    status,
    series: seriesRef.current,
    seriesVersion,
  };
}
