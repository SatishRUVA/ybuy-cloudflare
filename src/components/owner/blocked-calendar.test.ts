import { describe, expect, it } from "vitest";
import { daysToRanges, rangesToDays } from "./blocked-calendar";

describe("blocked calendar helpers", () => {
  it("expands and merges consecutive days, across month ends", () => {
    const days = rangesToDays([{ startsOn: "2027-01-30", endsOn: "2027-02-02" }]);
    expect([...days]).toEqual(["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"]);
    expect(daysToRanges(days, "2027-01-01")).toEqual([{ startsOn: "2027-01-30", endsOn: "2027-02-02" }]);
  });

  it("keeps gaps as separate ranges and drops past days", () => {
    const days = new Set(["2027-03-01", "2027-03-02", "2027-03-05"]);
    expect(daysToRanges(days, "2027-03-02")).toEqual([
      { startsOn: "2027-03-02", endsOn: "2027-03-02" },
      { startsOn: "2027-03-05", endsOn: "2027-03-05" },
    ]);
  });
});
