// Central Time (America/Chicago) formatting helpers used across the AI Review
// surfaces. Times are always rendered like "2026-06-21 11:42 AM CT" so the
// chronological history is unambiguous regardless of the viewer's locale.

const CT = "America/Chicago";

function partsFor(iso: string | Date, options: Intl.DateTimeFormatOptions) {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CT,
    hour12: true,
    ...options,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { d, get };
}

export function fmtCTDate(iso: string | Date): string {
  const { get } = partsFor(iso, { year: "numeric", month: "2-digit", day: "2-digit" });
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function fmtCTTime(iso: string | Date, withSeconds = false): string {
  const { get } = partsFor(iso, {
    hour: "numeric",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
  });
  const sec = withSeconds ? `:${get("second")}` : "";
  return `${get("hour")}:${get("minute")}${sec} ${get("dayPeriod")} CT`;
}

export function fmtCT(iso: string | Date, withSeconds = false): string {
  return `${fmtCTDate(iso)} ${fmtCTTime(iso, withSeconds)}`;
}

/** "Jul 22, 2026 • 9:35:42 AM CT" */
export function fmtCTFull(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (!isFinite(d.getTime())) return "—";
  const { get } = partsFor(d, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
  return `${get("month")} ${get("day")}, ${get("year")} • ${get("hour")}:${get("minute")}:${get("second")} ${get("dayPeriod")} CT`;
}

/** "Jul 22 • 9:35 AM CT" */
export function fmtCTCompact(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (!isFinite(d.getTime())) return "—";
  const { get } = partsFor(d, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${get("month")} ${get("day")} • ${get("hour")}:${get("minute")} ${get("dayPeriod")} CT`;
}

export function fmtCTRelative(iso: string | Date | null | undefined): string {
  if (!iso) return "never";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const diffMs = Date.now() - d.getTime();
  const sec = Math.max(0, Math.round(diffMs / 1000));
  if (sec < 45) return `${sec} second${sec === 1 ? "" : "s"} ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
  const day = Math.round(hr / 24);
  return `${day} day${day === 1 ? "" : "s"} ago`;
}

/** Traffic-light tone for how fresh a data source is. */
export function dataAgeTone(
  iso: string | Date | null | undefined,
): { tone: "green" | "yellow" | "red" | "gray"; dot: string; ageMs: number | null } {
  if (!iso) return { tone: "gray", dot: "⚪", ageMs: null };
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (!isFinite(d.getTime())) return { tone: "gray", dot: "⚪", ageMs: null };
  const ageMs = Date.now() - d.getTime();
  if (ageMs < 5 * 60_000) return { tone: "green", dot: "🟢", ageMs };
  if (ageMs < 15 * 60_000) return { tone: "yellow", dot: "🟡", ageMs };
  return { tone: "red", dot: "🔴", ageMs };
}
