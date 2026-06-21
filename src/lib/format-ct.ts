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

export function fmtCTRelative(iso: string | Date | null | undefined): string {
  if (!iso) return "never";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const diffMs = Date.now() - d.getTime();
  const min = Math.round(diffMs / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const day = Math.round(hr / 24);
  return `${day} day${day === 1 ? "" : "s"} ago`;
}
