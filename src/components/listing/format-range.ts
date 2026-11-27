import type { DateRange } from "@/lib/quote/schema";

const dayFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const asDate = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** "Mar 10 – 12, 2099", or a single day. Dates are calendar days, so format in UTC. */
export function formatRange(r: DateRange): string {
  return r.startsOn === r.endsOn
    ? dayFmt.format(asDate(r.startsOn))
    : dayFmt.formatRange(asDate(r.startsOn), asDate(r.endsOn));
}

const shortFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "Pickup Nov 25 · Return Nov 26 · 1 day" (days come from the server quote). */
export function formatRentalSpan(startDate: string, endDate: string, days: number): string {
  return `Pickup ${shortFmt.format(asDate(startDate))} · Return ${shortFmt.format(asDate(endDate))} · ${days} ${days === 1 ? "day" : "days"}`;
}
