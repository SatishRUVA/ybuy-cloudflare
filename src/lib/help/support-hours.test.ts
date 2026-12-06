import { describe, expect, it } from "vitest";
import { callbackWindows, isSupportOpen, nextOpening, parseSupportSchedule, type SupportSchedule } from "./support-hours";

const schedule: SupportSchedule = {
  timezone: "America/Chicago",
  hours: {
    monday: { open: "09:00", close: "17:00" },
    tuesday: { open: "09:00", close: "17:00" },
    wednesday: { open: "09:00", close: "17:00" },
    thursday: { open: "09:00", close: "17:00" },
    friday: { open: "09:00", close: "17:00" },
    saturday: null,
    sunday: null,
  },
  holidays: ["2026-12-25"],
};

describe("isSupportOpen", () => {
  it("includes opening and excludes closing, in local time", () => {
    expect(isSupportOpen(new Date("2026-12-07T14:59:59Z"), schedule)).toBe(false);
    expect(isSupportOpen(new Date("2026-12-07T15:00:00Z"), schedule)).toBe(true);
    expect(isSupportOpen(new Date("2026-12-07T22:59:59Z"), schedule)).toBe(true);
    expect(isSupportOpen(new Date("2026-12-07T23:00:00Z"), schedule)).toBe(false);
  });

  it("closes on local holidays and closed weekdays", () => {
    expect(isSupportOpen(new Date("2026-12-25T18:00:00Z"), schedule)).toBe(false);
    expect(isSupportOpen(new Date("2026-12-26T18:00:00Z"), schedule)).toBe(false);
    expect(isSupportOpen(new Date("2026-12-24T18:00:00Z"), schedule)).toBe(true);
  });

  it("uses the correct offset on either side of both DST changes", () => {
    expect(isSupportOpen(new Date("2026-03-06T15:00:00Z"), schedule)).toBe(true);
    expect(isSupportOpen(new Date("2026-03-09T14:00:00Z"), schedule)).toBe(true);
    expect(isSupportOpen(new Date("2026-03-09T13:59:59Z"), schedule)).toBe(false);
    expect(isSupportOpen(new Date("2026-10-30T14:00:00Z"), schedule)).toBe(true);
    expect(isSupportOpen(new Date("2026-11-02T15:00:00Z"), schedule)).toBe(true);
    expect(isSupportOpen(new Date("2026-11-02T14:59:59Z"), schedule)).toBe(false);
  });

  it("rejects malformed or overnight times during schedule parsing", () => {
    const hours = { ...schedule.hours, monday: { open: "17:00", close: "09:00" } };
    expect(parseSupportSchedule({ ...schedule, hours }).success).toBe(false);
    hours.monday.open = "9am";
    expect(parseSupportSchedule({ ...schedule, hours }).success).toBe(false);
  });
});

describe("support schedule parsing", () => {
  it("accepts midnight closing and rejects invalid zones and dates", () => {
    const hours = { ...schedule.hours, monday: { open: "09:00", close: "24:00" } };
    expect(parseSupportSchedule({ ...schedule, hours }).success).toBe(true);
    expect(parseSupportSchedule({ ...schedule, timezone: "Invalid/Zone" }).success).toBe(false);
    expect(parseSupportSchedule({ ...schedule, holidays: ["2026-02-30"] }).success).toBe(false);
  });
});

describe("nextOpening", () => {
  it("skips holidays and weekends and uses the next local opening", () => {
    expect(nextOpening(new Date("2026-12-24T23:00:00Z"), schedule)?.toISOString()).toBe("2026-12-28T15:00:00.000Z");
  });

  it("returns null when no opening exists within 14 days", () => {
    const hours = Object.fromEntries(Object.keys(schedule.hours).map((day) => [day, null]));
    const closed = parseSupportSchedule({ ...schedule, hours });
    expect(closed.success && nextOpening(new Date("2026-12-24T23:00:00Z"), closed.data)).toBeNull();
  });

  it("finds the first valid opening after a spring-forward gap", () => {
    const spring = { ...schedule, hours: { ...schedule.hours, sunday: { open: "02:30", close: "04:00" } } };
    expect(nextOpening(new Date("2026-03-08T07:30:00Z"), spring)?.toISOString()).toBe("2026-03-08T08:00:00.000Z");
  });
});

describe("callbackWindows", () => {
  it("skips started windows and holidays while counting business days", () => {
    const windows = callbackWindows(new Date("2026-12-24T17:00:00Z"), schedule);
    expect(windows.map(({ start }) => start.toISOString())).toEqual([
      "2026-12-24T19:00:00.000Z", "2026-12-24T21:00:00.000Z",
      "2026-12-28T15:00:00.000Z", "2026-12-28T17:00:00.000Z",
      "2026-12-28T19:00:00.000Z", "2026-12-28T21:00:00.000Z",
    ]);
  });

  it("converts Sunday windows across both 2026 DST transitions", () => {
    const sunday = { ...schedule, hours: { ...schedule.hours, sunday: { open: "00:00", close: "06:00" } } };
    const spring = callbackWindows(new Date("2026-03-08T05:00:00Z"), sunday, 1);
    expect(spring.map(({ start, end }) => [start.toISOString(), end.toISOString()])).toEqual([
      ["2026-03-08T09:00:00.000Z", "2026-03-08T11:00:00.000Z"],
    ]);
    const fall = callbackWindows(new Date("2026-11-01T04:00:00Z"), sunday, 1);
    expect(fall.map(({ start, end }) => [start.toISOString(), end.toISOString()])).toEqual([
      ["2026-11-01T08:00:00.000Z", "2026-11-01T10:00:00.000Z"],
      ["2026-11-01T10:00:00.000Z", "2026-11-01T12:00:00.000Z"],
    ]);
  });
});
