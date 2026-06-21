import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchFuturesQuote, type FuturesQuote } from "@/lib/futures.functions";

/**
 * Polls Yahoo for an E-mini / futures quote.
 *  - Default symbol: ES=F (E-mini S&P 500)
 *  - Refetches every 30s during market hours, 90s otherwise.
 *
 * Designed for extension — change the symbol prop to add VIX / NQ / etc.
 */
export function useFuturesQuote(symbol = "ES=F", marketOpen = true) {
  const fn = useServerFn(fetchFuturesQuote);
  return useQuery<FuturesQuote>({
    queryKey: ["futures-quote", symbol],
    queryFn: () => fn({ data: { symbol } }),
    refetchInterval: marketOpen ? 30_000 : 90_000,
    staleTime: 20_000,
    retry: 1,
  });
}
