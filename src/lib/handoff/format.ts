/** Window times are stored in UTC and shown in the listing's time zone (never the device's). */
function zone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

function clock(iso: string, tz: string, withSuffix: boolean): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone(tz),
    hour12: true,
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const minutes = get("minute") === "00" ? "" : `:${get("minute")}`;
  return `${get("hour")}${minutes}${withSuffix ? get("dayPeriod").toLowerCase() : ""}`;
}

/** "9am–10am" */
export function formatSlotRange(startIso: string, endIso: string, tz: string): string {
  return `${clock(startIso, tz, true)}–${clock(endIso, tz, true)}`;
}

/** "Fri, Nov 28" */
export function formatSlotDay(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: zone(tz) }).format(
    new Date(iso),
  );
}

/** "Fri, Nov 28 · 9am–10am" */
export function formatSlotFull(startIso: string, endIso: string, tz: string): string {
  return `${formatSlotDay(startIso, tz)} · ${formatSlotRange(startIso, endIso, tz)}`;
}

/** "3:45pm" in the listing's zone, for deadlines. */
export function formatSlotClock(iso: string, tz: string): string {
  return clock(iso, tz, true);
}
