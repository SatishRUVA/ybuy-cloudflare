import { describe, expect, it } from "vitest";
import {
  addDays,
  collapseDays,
  dayKind,
  disabledReason,
  diffDays,
  nextSelection,
  rentalLength,
  shiftDayByMonths,
  type RangeRules,
} from "./range";

const rules: RangeRules = {
  today: "2027-03-10",
  blocked: [{ startsOn: "2027-03-20", endsOn: "2027-03-22" }],
  maxDays: 14,
};

describe("range arithmetic", () => {
  it("counts return minus pickup, minimum 1, across month ends", () => {
    expect(diffDays("2026-12-18", "2026-12-25")).toBe(7);
    expect(rentalLength("2026-12-18", "2026-12-25")).toBe(7);
    expect(rentalLength("2027-03-10", "2027-03-10")).toBe(1);
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(shiftDayByMonths("2027-01-31", 1)).toBe("2027-02-28");
  });
});

describe("nextSelection", () => {
  it("first click sets pickup, second sets return", () => {
    const a = nextSelection({ start: null, end: null }, "2027-03-12");
    expect(a).toEqual({ start: "2027-03-12", end: null });
    expect(nextSelection(a, "2027-03-15")).toEqual({ start: "2027-03-12", end: "2027-03-15" });
  });
  it("allows a same-day return", () => {
    expect(nextSelection({ start: "2027-03-12", end: null }, "2027-03-12")).toEqual({
      start: "2027-03-12",
      end: "2027-03-12",
    });
  });
  it("restarts when clicking before the start or after a complete range", () => {
    expect(nextSelection({ start: "2027-03-12", end: null }, "2027-03-11")).toEqual({
      start: "2027-03-11",
      end: null,
    });
    expect(nextSelection({ start: "2027-03-12", end: "2027-03-15" }, "2027-03-13")).toEqual({
      start: "2027-03-13",
      end: null,
    });
  });
});

describe("dayKind", () => {
  const sel = { start: "2027-03-12", end: "2027-03-15" };
  it("marks ends and the band between", () => {
    expect(dayKind("2027-03-12", sel)).toBe("start");
    expect(dayKind("2027-03-13", sel)).toBe("middle");
    expect(dayKind("2027-03-15", sel)).toBe("end");
    expect(dayKind("2027-03-16", sel)).toBeNull();
    expect(dayKind("2027-03-12", { start: "2027-03-12", end: "2027-03-12" })).toBe("single");
    expect(dayKind("2027-03-12", { start: "2027-03-12", end: null })).toBe("start");
  });
});

describe("disabledReason", () => {
  it("disables past and unavailable days", () => {
    expect(disabledReason("2027-03-09", rules)).toBe("past");
    expect(disabledReason("2027-03-10", rules)).toBeNull();
    expect(disabledReason("2027-03-21", rules)).toBe("unavailable");
  });
  it("blocks a return that would span an unavailable day", () => {
    expect(disabledReason("2027-03-19", rules, "2027-03-18")).toBeNull();
    expect(disabledReason("2027-03-23", rules, "2027-03-18")).toBe("spans_unavailable");
    expect(disabledReason("2027-03-23", rules, "2027-03-23")).toBeNull();
  });
  it("allows returning on the first unavailable day (the rental ends the day before)", () => {
    expect(disabledReason("2027-03-20", rules, "2027-03-18")).toBeNull();
    expect(disabledReason("2027-03-21", rules, "2027-03-18")).toBe("spans_unavailable");
    expect(disabledReason("2027-03-20", rules, "2027-03-20")).toBe("unavailable");
  });
  it("enforces max and min length from the pickup", () => {
    expect(disabledReason("2027-04-06", rules, "2027-03-23")).toBeNull(); // 14 days
    expect(disabledReason("2027-04-07", rules, "2027-03-23")).toBe("too_long");
    const min = { ...rules, minDays: 2 };
    expect(disabledReason("2027-03-13", min, "2027-03-12")).toBe("too_short");
    expect(disabledReason("2027-03-14", min, "2027-03-12")).toBeNull();
  });
  it("lets days before the pickup restart the range", () => {
    expect(disabledReason("2027-03-11", rules, "2027-03-12")).toBeNull();
  });
});

describe("collapseDays", () => {
  it("merges consecutive days across month ends and ignores duplicates", () => {
    expect(collapseDays(["2027-02-01", "2027-01-31", "2027-01-31", "2027-02-05"])).toEqual([
      { startsOn: "2027-01-31", endsOn: "2027-02-01" },
      { startsOn: "2027-02-05", endsOn: "2027-02-05" },
    ]);
  });
});
