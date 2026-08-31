import { createServerFn } from "@tanstack/react-start";
import type { SpyPrice } from "@/lib/spy-session";

/** Canonical current SPY price, session-aware (regular / extended / overnight). */
export const fetchSpySession = createServerFn({ method: "GET" }).handler(
  async (): Promise<SpyPrice> => {
    const { resolveSpyPrice } = await import("@/lib/spy-session.server");
    return resolveSpyPrice();
  },
);
