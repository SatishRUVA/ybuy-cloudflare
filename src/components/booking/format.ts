import { isValidTimeZone, zoneAbbreviation } from "@/lib/time/format";

/** "09:00" → "9am", "12:30" → "12:30pm". Times are the owner's local wall-clock times. */
export function formatClock(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "pm" : "am";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, "0")}${suffix}`;
}

/**
 * "9am–12pm", in the listing's wall-clock time. With the listing zone and the viewer's zone,
 * appends the listing's abbreviation ("9am–12pm CT") when the two differ (docs/listing-rules.md, Times).
 */
export function formatWindow(
  start: string,
  end: string,
  zone: { tz?: string | null | undefined; viewerTz?: string | null | undefined; date?: string | null | undefined } = {},
): string {
  const base = `${formatClock(start)}–${formatClock(end)}`;
  if (!isValidTimeZone(zone.tz) || !isValidTimeZone(zone.viewerTz)) return base;
  const at = zone.date ? `${zone.date}T12:00:00Z` : Date.now();
  const abbr = zoneAbbreviation(at, zone.tz);
  return abbr === zoneAbbreviation(at, zone.viewerTz) ? base : `${base} ${abbr}`;
}

const shortFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** Calendar date "Nov 28" (UTC so the day never shifts). */
export function formatShortDate(iso: string): string {
  return shortFmt.format(new Date(`${iso}T00:00:00Z`));
}

/** "Nov 28 – Nov 29" or a single day. */
export function formatDateSpan(start: string, end: string): string {
  return start === end
    ? formatShortDate(start)
    : `${formatShortDate(start)} – ${formatShortDate(end)}`;
}
