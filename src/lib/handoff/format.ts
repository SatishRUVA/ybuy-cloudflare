import { formatDate, formatRange, formatTime, formatTimeRange, isValidTimeZone } from "@/lib/time/format";

/**
 * Handoff window times are stored in UTC and shown in the listing's time zone (never the
 * device's). Pass the viewer's zone to append the listing's abbreviation ("CT") when it differs;
 * leave it null during the server render.
 */
const zone = (tz: string) => (isValidTimeZone(tz) ? tz : "UTC");
const opts = (tz: string, viewerTz?: string | null) => ({
  tz: zone(tz),
  showZone: viewerTz ? ("auto" as const) : false,
  viewerTz,
});

/** "9am–10am" (+ " CT") */
export function formatSlotRange(startIso: string, endIso: string, tz: string, viewerTz?: string | null): string {
  return formatTimeRange(startIso, endIso, opts(tz, viewerTz));
}

/** "Fri, Nov 28" */
export function formatSlotDay(iso: string, tz: string): string {
  return formatDate(iso, { tz: zone(tz), weekday: true });
}

/** "Fri, Nov 28 · 9am–10am" (+ " CT") */
export function formatSlotFull(startIso: string, endIso: string, tz: string, viewerTz?: string | null): string {
  return formatRange(startIso, endIso, opts(tz, viewerTz));
}

/** "3:45pm" (+ " CT") in the listing's zone, for deadlines. */
export function formatSlotClock(iso: string, tz: string, viewerTz?: string | null): string {
  return formatTime(iso, opts(tz, viewerTz));
}
