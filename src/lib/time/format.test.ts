import { describe, expect, it } from "vitest";
import {
  calendarDateIn,
  formatDateTime,
  formatRange,
  formatRelative,
  formatTime,
  formatUtc,
  isValidTimeZone,
  serverTimeZone,
  zoneAbbreviation,
} from "./format";
import { formatSlotRange } from "@/lib/handoff/format";
import { formatWindow } from "@/components/booking/format";

const PT = "America/Los_Angeles";
const CT = "America/Chicago";

describe("time helpers (docs/listing-rules.md, Times)", () => {
  it("a PT viewer sees a CT listing's bid end in PT", () => {
    const bidEnd = "2027-07-10T01:00:00Z"; // 8pm CT on Jul 9
    expect(formatDateTime(bidEnd, { tz: PT, showZone: "auto", viewerTz: PT })).toBe("Jul 9, 6pm");
    expect(formatDateTime(bidEnd, { tz: PT, showZone: true })).toBe("Jul 9, 6pm PT");
  });

  it("a pickup window stays in listing time, with CT shown only to a viewer elsewhere", () => {
    const start = "2027-07-09T14:00:00Z";
    const end = "2027-07-09T15:30:00Z";
    expect(formatSlotRange(start, end, CT, PT)).toBe("9am–10:30am CT");
    expect(formatSlotRange(start, end, CT, CT)).toBe("9am–10:30am");
  });

  it("owner handoff hours stay in listing wall-clock time, with CT for a viewer elsewhere", () => {
    expect(formatWindow("09:00", "12:30", { tz: CT, viewerTz: PT, date: "2027-07-09" })).toBe("9am–12:30pm CT");
    expect(formatWindow("09:00", "12:30", { tz: CT, viewerTz: CT, date: "2027-07-09" })).toBe("9am–12:30pm");
    expect(formatWindow("09:00", "12:30", { tz: CT, viewerTz: null })).toBe("9am–12:30pm");
    expect(formatWindow("09:00", "12:30")).toBe("9am–12:30pm");
  });

  it("crosses the spring DST boundary in the listing zone", () => {
    expect(formatTime("2027-03-14T07:30:00Z", { tz: CT, showZone: true })).toBe("1:30am CT");
    expect(formatTime("2027-03-14T08:30:00Z", { tz: CT, showZone: true })).toBe("3:30am CT");
    expect(formatRange("2027-03-14T07:30:00Z", "2027-03-14T08:30:00Z", { tz: CT })).toBe("Sun, Mar 14 · 1:30am–3:30am");
    expect(calendarDateIn(CT, "2027-03-14T05:59:00Z")).toBe("2027-03-13");
    expect(calendarDateIn(CT, "2027-03-14T06:00:00Z")).toBe("2027-03-14");
  });

  it("accepts only IANA zones and falls back profile → listing → Central", () => {
    expect(isValidTimeZone("America/Chicago")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("CST")).toBe(false);
    expect(isValidTimeZone("Mars/Base")).toBe(false);
    expect(serverTimeZone(PT, CT)).toBe(PT);
    expect(serverTimeZone("nope", "America/Denver")).toBe("America/Denver");
    expect(serverTimeZone(null, null)).toBe(CT);
  });

  it("abbreviations, UTC and relative text", () => {
    expect(zoneAbbreviation("2027-01-01T00:00:00Z", "UTC")).toBe("UTC");
    expect(zoneAbbreviation("2027-01-01T00:00:00Z", "America/Phoenix")).toMatch(/^(MT|MST)$/);
    expect(formatUtc("2027-01-05T03:04:05.678Z")).toBe("2027-01-05 03:04:05 UTC");
    expect(formatRelative("2027-01-05T03:00:00Z", { now: Date.parse("2027-01-05T05:00:00Z") })).toBe("2 hours ago");
  });
});
