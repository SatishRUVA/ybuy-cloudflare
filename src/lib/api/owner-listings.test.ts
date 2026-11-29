import { describe, expect, it } from "vitest";
import {
  BiddingInputSchema,
  ERROR_MESSAGES,
  StepInputSchemas,
  WIZARD_STEPS,
  errorMessage,
} from "@/lib/api/schemas/owner-listing";

describe("owner listing schemas", () => {
  it("accepts a valid pricing step and rejects a malformed one", () => {
    const ok = StepInputSchemas.pricing.safeParse({
      dailyRateCents: 500,
      quantity: 2,
      weeklyDiscountBps: 1000,
      monthlyDiscountBps: 2500,
    });
    expect(ok.success).toBe(true);
    expect(StepInputSchemas.pricing.safeParse({ dailyRateCents: "5", quantity: 1, weeklyDiscountBps: 0, monthlyDiscountBps: 0 }).success).toBe(false);
  });

  it("checks handoff and availability shapes only (limits are the server's)", () => {
    const handoff = {
      area: "Dundee", pickupArea: "Near the park", zip: "68132", presets: ["mornings"], customHours: null,
      timezone: "America/Chicago", capacity: 1, turnaroundDays: 0, deliveryEnabled: false,
      deliveryFeeCents: null, radiusMiles: null, installationOffered: false, installationFeeCents: null,
    };
    expect(StepInputSchemas.handoff.safeParse(handoff).success).toBe(true);
    expect(StepInputSchemas.handoff.safeParse({ ...handoff, customHours: [{ weekday: 1, open: "9am", close: "17:00" }] }).success).toBe(false);
    const avail = { ranges: [], opensOn: "2026-12-01", closesOn: "2026-12-30", noticeDays: 0, weekdays: [1, 2] };
    expect(StepInputSchemas.availability.safeParse(avail).success).toBe(true);
    expect(StepInputSchemas.availability.safeParse({ ...avail, closesOn: "soon" }).success).toBe(false);
    expect(StepInputSchemas.availability.safeParse({ ...avail, weekdays: [] }).success).toBe(false);
  });

  it("has six wizard steps and no bidding step", () => {
    expect(WIZARD_STEPS).toHaveLength(6);
    expect(WIZARD_STEPS as readonly string[]).not.toContain("bidding");
  });

  it("maps server codes to messages and falls back for unknown ones", () => {
    expect(errorMessage("value_too_high")).toBe(ERROR_MESSAGES.value_too_high);
    expect(errorMessage("monthly_below_weekly")).toMatch(/monthly/i);
    expect(errorMessage("something_new")).toMatch(/try again/i);
  });

  it("checks the bidding shape and explains the bidding codes", () => {
    const open = { enabled: true, startDate: "2026-12-05", endDate: "2026-12-07", quantity: 1, minBidCents: 350 };
    expect(BiddingInputSchema.safeParse(open).success).toBe(true);
    expect(BiddingInputSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(BiddingInputSchema.safeParse({ ...open, minBidCents: 3.5 }).success).toBe(false);
    expect(BiddingInputSchema.safeParse({ ...open, startDate: "Dec 5" }).success).toBe(false);
    for (const c of ["window_too_short", "too_soon", "min_bid_out_of_range", "not_closed", "not_published"]) {
      expect(errorMessage(c)).not.toMatch(/couldn't save/i);
    }
  });
});
