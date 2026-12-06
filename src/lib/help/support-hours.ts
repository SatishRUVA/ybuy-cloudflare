import { z } from "zod";

const dayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const closeTime = z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/);
const dayHours = z.object({ open: time, close: closeTime }).refine(
  (value) => value.open < value.close,
  "Closing time must be after opening time",
);
const holiday = z.iso.date();

export const SupportScheduleSchema = z.object({
  timezone: z.string().refine((value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value });
      return !/^[+-]/.test(value);
    } catch {
      return false;
    }
  }, "Invalid IANA timezone"),
  hours: z.object({
    monday: dayHours.nullable().default(null),
    tuesday: dayHours.nullable().default(null),
    wednesday: dayHours.nullable().default(null),
    thursday: dayHours.nullable().default(null),
    friday: dayHours.nullable().default(null),
    saturday: dayHours.nullable().default(null),
    sunday: dayHours.nullable().default(null),
  }),
  holidays: z.array(holiday),
});

export type SupportSchedule = z.infer<typeof SupportScheduleSchema>;
export type SupportDay = (typeof dayNames)[number];
export type SupportHours = SupportSchedule["hours"];

export function parseSupportSchedule(value: unknown) {
  return SupportScheduleSchema.safeParse(value);
}

function formatter(timezone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function localParts(date: Date, format: Intl.DateTimeFormat) {
  const parts = format.formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function minuteOfDay(value: string) {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

function localDate(now: Date, format: Intl.DateTimeFormat) {
  const { year, month, day } = localParts(now, format);
  return new Date(Date.UTC(year, month - 1, day));
}

function hoursFor(date: Date, schedule: SupportSchedule) {
  const day = dayNames[date.getUTCDay()];
  if (!day || schedule.holidays.includes(dateKey(date))) return null;
  return schedule.hours[day];
}

// A local clock time can map to zero, one or two instants around a DST transition.
function instantsFor(date: Date, minute: number, format: Intl.DateTimeFormat): Date[] {
  const target = date.getTime() + minute * 60_000;
  const offsets = new Set<number>();
  for (let hour = -36; hour <= 36; hour += 6) {
    const sample = new Date(target + hour * 3_600_000);
    const p = localParts(sample, format);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - sample.getTime());
  }
  return [...offsets]
    .map((offset) => target - offset)
    .filter((instant) => {
      const p = localParts(new Date(instant), format);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) === target;
    })
    .sort((a, b) => a - b)
    .map((instant) => new Date(instant));
}

export function isSupportOpen(now: Date, schedule: SupportSchedule): boolean {
  const format = formatter(schedule.timezone);
  const date = localDate(now, format);
  const hours = hoursFor(date, schedule);
  if (!hours) return false;
  const local = localParts(now, format);
  const current = local.hour * 60 + local.minute;
  return current >= minuteOfDay(hours.open) && current < minuteOfDay(hours.close);
}

export function nextOpening(now: Date, schedule: SupportSchedule): Date | null {
  const format = formatter(schedule.timezone);
  const firstDay = localDate(now, format);
  const limit = now.getTime() + 14 * 24 * 3_600_000;
  for (let offset = 0; offset <= 14; offset++) {
    const day = new Date(firstDay.getTime() + offset * 86_400_000);
    const hours = hoursFor(day, schedule);
    if (!hours) continue;
    let candidates = instantsFor(day, minuteOfDay(hours.open), format);
    if (!candidates.length) {
      for (let minute = minuteOfDay(hours.open) + 1; minute < minuteOfDay(hours.close); minute++) {
        candidates = instantsFor(day, minute, format);
        if (candidates.length) break;
      }
    }
    const opening = candidates
      .find((instant) => instant.getTime() > now.getTime() && instant.getTime() <= limit);
    if (opening) return opening;
  }
  return null;
}

export function callbackWindows(now: Date, schedule: SupportSchedule, days = 2, size = 120) {
  if (!Number.isInteger(days) || days < 1 || !Number.isInteger(size) || size < 1) {
    throw new RangeError("Callback days and size must be positive integers");
  }
  const format = formatter(schedule.timezone);
  const firstDay = localDate(now, format);
  const windows: { start: Date; end: Date }[] = [];
  let businessDays = 0;
  if (dayNames.every((day) => schedule.hours[day] === null)) return windows;
  for (let offset = 0; offset <= days * 7 + schedule.holidays.length && businessDays < days; offset++) {
    const day = new Date(firstDay.getTime() + offset * 86_400_000);
    const hours = hoursFor(day, schedule);
    if (!hours) continue;
    businessDays++;
    const close = minuteOfDay(hours.close);
    for (let startMinute = minuteOfDay(hours.open); startMinute + size <= close; startMinute += size) {
      const starts = instantsFor(day, startMinute, format);
      const ends = instantsFor(day, startMinute + size, format);
      for (const start of starts) {
        const end = ends.find((candidate) => candidate.getTime() - start.getTime() === size * 60_000);
        if (end && start.getTime() > now.getTime()) windows.push({ start, end });
      }
    }
  }
  return windows.sort((a, b) => a.start.getTime() - b.start.getTime());
}
