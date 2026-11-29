import { describe, expect, it } from "vitest";
import {
  applyBps,
  bidDatesProblem,
  bidRange,
  biddingUnavailableReason,
  earliestBidStart,
  quickPicks,
  type BidLimits,
  type BidListing,
} from "@/lib/listing/bidding";

const limits: BidLimits = { minStartDays: 2, floorBps: 7000, capBps: 13000, maxDays: 30 };
// 2026-12-01 is a Tuesday.
const today = "2026-12-01";
const win: BidListing = {
  opensOn: "2026-12-01",
  closesOn: "2026-12-30",
  noticeDays: 0,
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  blocked: [],
};

describe("bidding helpers", () => {
  it("rounds floor and cap like the database", () => {
    expect(applyBps(2500, 7000)).toBe(1750);
    expect(bidRange(2501, limits)).toEqual({ floorCents: 1751, capCents: 3251 });
  });

  it("starts at the later of today + min days, notice and opening date", () => {
    expect(earliestBidStart(today, win, limits)).toBe("2026-12-03");
    expect(earliestBidStart(today, { ...win, opensOn: "2026-12-10" }, limits)).toBe("2026-12-10");
    expect(earliestBidStart(today, { ...win, noticeDays: 5 }, limits)).toBe("2026-12-06");
  });

  it("explains a window that closes too soon", () => {
    expect(biddingUnavailableReason(today, { ...win, closesOn: "2026-12-02" }, limits)).toMatch(/2 days away/);
    expect(biddingUnavailableReason(today, win, limits)).toBeNull();
  });

  it("checks dates", () => {
    expect(bidDatesProblem("2026-12-03", "2026-12-05", today, win, limits)).toBeNull();
    expect(bidDatesProblem("2026-12-02", "2026-12-05", today, win, limits)).toMatch(/further out/);
    expect(bidDatesProblem("2026-12-05", "2026-12-05", today, win, limits)).toMatch(/after the first day/);
    expect(bidDatesProblem("2026-12-29", "2026-12-31", today, win, limits)).toBeNull();
    expect(bidDatesProblem("2026-12-29", "2027-01-02", today, win, limits)).toMatch(/outside/);
    const blocked = { ...win, blocked: [{ startsOn: "2026-12-04", endsOn: "2026-12-04" }] };
    expect(bidDatesProblem("2026-12-03", "2026-12-05", today, blocked, limits)).toMatch(/blocked/);
    expect(bidDatesProblem("2026-12-03", "2027-02-05", today, win, limits)).toMatch(/up to 30/);
  });

  it("offers weekend, 3 day and week picks that fit", () => {
    const picks = quickPicks(today, win, limits);
    expect(picks.map((p) => p.label)).toEqual(["Next weekend", "3 days", "A week"]);
    expect(picks[0]).toMatchObject({ start: "2026-12-05", end: "2026-12-07" });
    expect(picks[1]).toMatchObject({ start: "2026-12-03", end: "2026-12-06" });
  });

  it("skips picks the weekdays or blocked days rule out", () => {
    const weekdaysOnly = { ...win, weekdays: [1, 2, 3, 4, 5] };
    expect(quickPicks(today, weekdaysOnly, limits).some((p) => p.label === "Next weekend")).toBe(false);
    expect(quickPicks(today, { ...win, closesOn: "2026-12-04" }, limits)).toEqual([]);
  });
});
