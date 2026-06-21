// Timestamp Integrity v1 (v2.7.0)
// Single source of truth for "no future timestamps anywhere".
// Clamp any user-visible timestamp to `now` so a clock-drift or backfill
// bug can never render a future Central Time.

export function clampToNow(iso: string | Date | null | undefined, toleranceMs = 60_000): string | null {
  if (!iso) return null;
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (!isFinite(d.getTime())) return null;
  const now = Date.now();
  if (d.getTime() > now + toleranceMs) return new Date(now).toISOString();
  return d.toISOString();
}

export function isFutureTimestamp(iso: string | Date | null | undefined, toleranceMs = 60_000): boolean {
  if (!iso) return false;
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (!isFinite(d.getTime())) return false;
  return d.getTime() > Date.now() + toleranceMs;
}

export type TimestampAudit = {
  utcNowIso: string;
  ctNow: string;
  serverNow: string;
  futureCount: number;
  futureSamples: { source: string; ts: string }[];
  score: number; // 0..100
};

export function auditTimestamps(samples: { source: string; ts: string | null | undefined }[]): TimestampAudit {
  const now = new Date();
  const future = samples
    .filter((s) => isFutureTimestamp(s.ts))
    .map((s) => ({ source: s.source, ts: String(s.ts) }));
  const score = future.length === 0 ? 100 : Math.max(0, 100 - future.length * 25);
  return {
    utcNowIso: now.toISOString(),
    ctNow: new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).format(now),
    serverNow: now.toString(),
    futureCount: future.length,
    futureSamples: future.slice(0, 10),
    score,
  };
}
