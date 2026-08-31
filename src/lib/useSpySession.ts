import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { fetchSpySession } from "@/lib/spy-session.functions";
import { spyScheduledSession, type SpyPrice } from "@/lib/spy-session";

/**
 * Canonical SPY anchor for the whole dashboard.
 * Polls fast while any SPY tape (regular / extended / overnight) is open.
 */
export function useSpySession() {
  const fn = useServerFn(fetchSpySession);
  const scheduled = spyScheduledSession();
  const interval =
    scheduled === "REGULAR" ? 15_000 : scheduled === "CLOSED" ? 300_000 : 45_000;
  return useQuery<SpyPrice>({
    queryKey: ["spy-session"],
    queryFn: () => fn(),
    refetchInterval: interval,
    staleTime: 10_000,
    retry: 1,
  });
}
