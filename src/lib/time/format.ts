/**
 * The one place that turns instants into text (docs/listing-rules.md, "Times").
 *
 * - Instants are stored in UTC and shown in the viewer's zone (browser Intl) by default.
 * - Handoff windows and owner handoff hours pass the listing's zone as `tz`.
 * - Server-rendered text passes `serverTimeZone(profileTz, listingTz)` and `showZone: true`.
 * - `showZone: "auto"` appends the abbreviation only when `tz` differs from `viewerTz`.
 *
 * Calling these during a server render without `tz` would use the server's zone (UTC on
 * Cloudflare); in React, render instants through <LocalTime> instead.
 */

export const FALLBACK_TIME_ZONE = "America/Chicago";

type Value = string | number | Date;
export type ZoneOption = boolean | "auto";
export type TimeOptions = {
  /** IANA zone to format in. Omit for the runtime's zone (the viewer's, in a browser). */
  tz?: string | null | undefined;
  /** true: always append the abbreviation; "auto": only when it differs from viewerTz. */
  showZone?: ZoneOption | undefined;
  /** The viewer's zone, for showZone "auto". Defaults to the runtime's zone. */
  viewerTz?: string | null | undefined;
};
type DateParts = { weekday?: boolean | undefined; year?: boolean | undefined };

const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", options);
    formatters.set(key, f);
  }
  return f;
}

const toDate = (value: Value) => (value instanceof Date ? value : new Date(value));

/** A real IANA zone name ("America/Chicago", "UTC"); not an offset or abbreviation. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(tz)) return false;
  if (!tz.includes("/") && tz !== "UTC") return false;
  try {
    fmt({ timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The first valid zone of the candidates, else America/Chicago. */
export function resolveTimeZone(...candidates: Array<string | null | undefined>): string {
  return candidates.find(isValidTimeZone) ?? FALLBACK_TIME_ZONE;
}

/** Zone for server-rendered text (emails, Stripe, notifications): profile, then listing, then CT. */
export function serverTimeZone(profileTz?: string | null, listingTz?: string | null): string {
  return resolveTimeZone(profileTz, listingTz);
}

/** The runtime's zone: the viewer's in a browser, the server's on the server. */
export function runtimeTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? tz : "UTC";
  } catch {
    return "UTC";
  }
}

const zoneOf = (tz: string | null | undefined) => (isValidTimeZone(tz) ? tz : undefined);

/** "CT", "PT", "UTC"; "GMT+1" where there is no common abbreviation. */
export function zoneAbbreviation(value: Value, tz?: string | null): string {
  const zone = zoneOf(tz) ?? runtimeTimeZone();
  const d = toDate(value);
  const name = (style: "shortGeneric" | "short") =>
    fmt({ timeZone: zone, timeZoneName: style }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";
  const generic = name("shortGeneric");
  return /^[A-Z]{2,5}$/.test(generic) ? generic : name("short");
}

function zoneSuffix(value: Value, o: TimeOptions): string {
  if (!o.showZone) return "";
  const abbr = zoneAbbreviation(value, o.tz);
  if (o.showZone === "auto" && abbr === zoneAbbreviation(value, o.viewerTz ?? runtimeTimeZone())) return "";
  return ` ${abbr}`;
}

function clock(d: Date, tz: string | undefined): string {
  const parts = fmt({ hour: "numeric", minute: "2-digit", hour12: true, ...(tz ? { timeZone: tz } : {}) }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const minutes = get("minute") === "00" ? "" : `:${get("minute")}`;
  return `${get("hour")}${minutes}${get("dayPeriod").toLowerCase()}`;
}

function day(d: Date, tz: string | undefined, o: DateParts = {}): string {
  return fmt({
    month: "short",
    day: "numeric",
    ...(o.weekday ? { weekday: "short" } : {}),
    ...(o.year ? { year: "numeric" } : {}),
    ...(tz ? { timeZone: tz } : {}),
  }).format(d);
}

/** "3:45pm", "9am" (+ " CT"). */
export function formatTime(value: Value, o: TimeOptions = {}): string {
  return `${clock(toDate(value), zoneOf(o.tz))}${zoneSuffix(value, o)}`;
}

/** "Nov 28" / "Fri, Nov 28" / "Nov 28, 2026" for an instant (+ " CT"). */
export function formatDate(value: Value, o: TimeOptions & DateParts = {}): string {
  return `${day(toDate(value), zoneOf(o.tz), o)}${zoneSuffix(value, o)}`;
}

/** "Nov 28, 3:45pm" (+ " CT"). */
export function formatDateTime(value: Value, o: TimeOptions & DateParts = {}): string {
  const d = toDate(value);
  const tz = zoneOf(o.tz);
  return `${day(d, tz, o)}, ${clock(d, tz)}${zoneSuffix(value, o)}`;
}

/** "9am–10am" (+ " CT"): times only. */
export function formatTimeRange(start: Value, end: Value, o: TimeOptions = {}): string {
  const tz = zoneOf(o.tz);
  return `${clock(toDate(start), tz)}–${clock(toDate(end), tz)}${zoneSuffix(start, o)}`;
}

/** "Fri, Nov 28 · 9am–10am CT", or "Fri, Nov 28, 9pm – Sat, Nov 29, 1am CT" across days. */
export function formatRange(start: Value, end: Value, o: TimeOptions & DateParts = {}): string {
  const tz = zoneOf(o.tz);
  const s = toDate(start);
  const e = toDate(end);
  const parts: DateParts = { weekday: o.weekday ?? true, year: o.year };
  if (day(s, tz, parts) === day(e, tz, parts)) return `${day(s, tz, parts)} · ${formatTimeRange(s, e, o)}`;
  return `${day(s, tz, parts)}, ${clock(s, tz)} – ${day(e, tz, parts)}, ${clock(e, tz)}${zoneSuffix(start, o)}`;
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];
const relativeFmt = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

/** "in 5 minutes", "2 hours ago", "yesterday"; "now" under a minute. Zone-independent. */
export function formatRelative(value: Value, o: { now?: number } = {}): string {
  const diff = toDate(value).getTime() - (o.now ?? Date.now());
  for (const [unit, ms] of RELATIVE_UNITS) {
    if (Math.abs(diff) >= ms) return relativeFmt.format(Math.round(diff / ms), unit);
  }
  return "now";
}

/** Exact UTC for tooltips and audit: "2026-12-06 14:06:29 UTC". */
export function formatUtc(value: Value): string {
  const d = toDate(value);
  return Number.isNaN(d.getTime()) ? "" : `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/**
 * A calendar date ("2026-11-28"), not an instant: formatted in UTC so the day never shifts with
 * the viewer's zone. "Nov 28" / "Fri, Nov 28" / "Nov 28, 2026".
 */
export function formatCalendarDate(ymd: string, o: DateParts & { month?: "short" | "long" } = {}): string {
  return fmt({
    month: o.month ?? "short",
    day: "numeric",
    ...(o.weekday ? { weekday: "short" } : {}),
    ...(o.year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  }).format(new Date(`${ymd.slice(0, 10)}T00:00:00Z`));
}

/** Today's calendar date in a zone, as YYYY-MM-DD (UTC if the zone is invalid). */
export function calendarDateIn(tz: string | null | undefined, now: Value = new Date()): string {
  const zone = zoneOf(tz);
  const d = toDate(now);
  if (!zone) return d.toISOString().slice(0, 10);
  const parts = fmt({ year: "numeric", month: "2-digit", day: "2-digit", timeZone: zone }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
