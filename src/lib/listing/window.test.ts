import { describe, expect, it } from "vitest";
import {
  computeWindow,
  dayModeOf,
  daysText,
  discountsThatWontApply,
  firstBookableDay,
  presetsMatching,
  slotWindows,
  suggestedDailyCents,
} from "./window";

const limits = { maxOpenDays: 30, maxAdvanceDays: 180 };
const presets = [
  { id: "mornings", label: "Mornings", open: "08:00", close: "12:00" },
  { id: "afternoons", label: "Afternoons", open: "12:00", close: "17:00" },
  { id: "evenings", label: "Evenings", open: "17:00", close: "21:00" },
];

describe("listing window helpers", () => {
  it("opens right away and clamps the length to the limit", () => {
    expect(computeWindow({ from: "now", fromDate: "", life: 7, endDate: "" }, "2027-01-10", limits)).toEqual({
      opensOn: "2027-01-10",
      closesOn: "2027-01-16",
      days: 7,
    });
    expect(computeWindow({ from: "now", fromDate: "", life: "date", endDate: "2027-06-01" }, "2027-01-10", limits).days).toBe(30);
  });

  it("clamps a later opening date to the advance limit and an end date before the start to one day", () => {
    const far = computeWindow({ from: "date", fromDate: "2030-01-01", life: 14, endDate: "" }, "2027-01-10", limits);
    expect(far.opensOn).toBe("2027-07-09");
    expect(computeWindow({ from: "now", fromDate: "", life: "date", endDate: "2027-01-01" }, "2027-01-10", limits).days).toBe(1);
  });

  it("notice only delays the first pickup, not the window", () => {
    expect(firstBookableDay("2027-01-10", "2027-01-10", 2)).toBe("2027-01-12");
    expect(firstBookableDay("2027-02-01", "2027-01-10", 2)).toBe("2027-02-01");
  });

  it("names the discounts a short window can't use", () => {
    const d = { weeklyBps: 1000, monthlyBps: 2500, weeklyMinDays: 7, monthlyMinDays: 30 };
    expect(discountsThatWontApply(14, d)).toEqual(["monthly"]);
    expect(discountsThatWontApply(5, d)).toEqual(["weekly", "monthly"]);
    expect(discountsThatWontApply(30, d)).toEqual([]);
  });

  it("suggests a price from the value with a floor", () => {
    expect(suggestedDailyCents(100_000, 400, 500)).toBe(4000);
    expect(suggestedDailyCents(5_000, 400, 500)).toBe(500);
    expect(suggestedDailyCents(0, 400, 500)).toBe(0);
  });

  it("describes weekday sets", () => {
    expect(dayModeOf([1, 2, 3, 4, 5])).toBe("weekdays");
    expect(dayModeOf([6, 0])).toBe("weekends");
    expect(daysText([1, 3])).toBe("Mon, Wed");
  });

  it("cuts 1-hour and 2-hour windows from merged hours", () => {
    const hours = [{ open: "08:00", close: "12:00" }, { open: "12:00", close: "14:00" }];
    expect(slotWindows(hours, 60)).toHaveLength(6);
    expect(slotWindows(hours, 120)).toEqual(["8 AM–10 AM", "10 AM–12 PM", "12 PM–2 PM"]);
  });

  it("recognises saved hours that came from presets, and custom ones", () => {
    expect(presetsMatching(presets, [{ open: "08:00", close: "12:00" }, { open: "17:00", close: "21:00" }])).toEqual([
      "mornings",
      "evenings",
    ]);
    expect(presetsMatching(presets, [{ open: "09:00", close: "15:00" }])).toBeNull();
  });
});
