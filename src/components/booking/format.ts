/** "09:00" → "9am", "12:30" → "12:30pm". Times are the owner's local wall-clock times. */
export function formatClock(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "pm" : "am";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, "0")}${suffix}`;
}

/** "9am–12pm" */
export function formatWindow(start: string, end: string): string {
  return `${formatClock(start)}–${formatClock(end)}`;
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
