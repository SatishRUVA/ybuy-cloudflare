/** Date-range logic for the shared calendar. Days are ISO "YYYY-MM-DD" strings (calendar days, UTC math). */

export type DayRange = { startsOn: string; endsOn: string };
export type Selection = { start: string | null; end: string | null };
export type DisabledReason =
  | "past"
  | "unavailable"
  | "too_short"
  | "too_long"
  | "spans_unavailable";

export type RangeRules = {
  today: string;
  /** Owner-blocked or booked days (inclusive ranges, from the server). */
  blocked: DayRange[];
  /** Fewest days between pickup and return (0 = same-day return allowed). */
  minDays?: number;
  /** Most days between pickup and return (from config). */
  maxDays?: number;
};

const MS_PER_DAY = 86_400_000;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

export const pad = (n: number) => String(n).padStart(2, "0");
export const toIso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

export function addDays(iso: string, n: number): string {
  return new Date(ms(iso) + n * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Return minus pickup, in days (may be 0). */
export function diffDays(from: string, to: string): number {
  return Math.round((ms(to) - ms(from)) / MS_PER_DAY);
}

/** Billable days, matching the quote engine: return − pickup, minimum 1. */
export function rentalLength(start: string, end: string): number {
  return Math.max(1, diffDays(start, end));
}

export function parseIso(iso: string): { y: number; m: number; d: number } {
  return { y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) - 1, d: Number(iso.slice(8, 10)) };
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

/** Weekday of the 1st, Sunday = 0. */
export function firstWeekday(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 1)).getUTCDay();
}

/** Shifts a month by `by`, returning a normalised {y, m}. */
export function shiftMonth(y: number, m: number, by: number): { y: number; m: number } {
  const d = new Date(Date.UTC(y, m + by, 1));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
}

/** Same day-of-month `by` months away, clamped to the month's length. */
export function shiftDayByMonths(iso: string, by: number): string {
  const { y, m, d } = parseIso(iso);
  const t = shiftMonth(y, m, by);
  return toIso(t.y, t.m, Math.min(d, daysInMonth(t.y, t.m)));
}

export function isBlocked(day: string, blocked: DayRange[]): boolean {
  return blocked.some((r) => day >= r.startsOn && day <= r.endsOn);
}

function crossesBlocked(a: string, b: string, blocked: DayRange[]): boolean {
  return blocked.some((r) => r.startsOn <= b && r.endsOn >= a);
}

/**
 * Why a day can't be chosen, or null. With a pickup chosen and no return yet, days before the
 * pickup restart the range; later days must keep the length within limits and not run across an
 * unavailable day. The rental ends the day before the return date (as in the quote), so the
 * return day itself may be unavailable ("return only").
 */
export function disabledReason(
  day: string,
  rules: RangeRules,
  pickup: string | null = null,
): DisabledReason | null {
  if (day < rules.today) return "past";
  if (pickup && day >= pickup) {
    const gap = diffDays(pickup, day);
    if (rules.minDays !== undefined && gap < rules.minDays) return "too_short";
    if (rules.maxDays !== undefined && gap > rules.maxDays) return "too_long";
    if (day > pickup) {
      return crossesBlocked(pickup, addDays(day, -1), rules.blocked) ? "spans_unavailable" : null;
    }
  }
  return isBlocked(day, rules.blocked) ? "unavailable" : null;
}

/** Collapses ISO days into inclusive ranges. */
export function collapseDays(days: string[]): DayRange[] {
  const out: DayRange[] = [];
  for (const d of [...days].sort()) {
    const last = out[out.length - 1];
    if (last && addDays(last.endsOn, 1) === d) last.endsOn = d;
    else if (!last || d > last.endsOn) out.push({ startsOn: d, endsOn: d });
  }
  return out;
}

/** First click = pickup; second = return. Before the pickup, or after a full range, restarts. */
export function nextSelection(sel: Selection, day: string): Selection {
  if (!sel.start || sel.end || day < sel.start) return { start: day, end: null };
  return { start: sel.start, end: day };
}

export type DayKind = "start" | "end" | "single" | "middle" | null;

export function dayKind(day: string, sel: Selection): DayKind {
  if (!sel.start) return null;
  if (day === sel.start) return sel.end === sel.start ? "single" : "start";
  if (sel.end && day === sel.end) return "end";
  if (sel.end && day > sel.start && day < sel.end) return "middle";
  return null;
}

export function reasonMessage(reason: DisabledReason): string {
  switch (reason) {
    case "spans_unavailable":
      return "That range includes a day that isn't available.";
    case "too_long":
      return "That's longer than the longest rental allowed.";
    case "too_short":
      return "That's shorter than the shortest rental allowed.";
    case "unavailable":
      return "That day isn't available.";
    default:
      return "That day has passed.";
  }
}
