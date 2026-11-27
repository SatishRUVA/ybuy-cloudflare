import { describe, expect, it } from "vitest";
import {
  ERROR_MESSAGES,
  StepInputSchemas,
  errorMessage,
} from "@/lib/api/schemas/owner-listing";

describe("owner listing schemas", () => {
  it("accepts a valid pricing step and rejects a malformed one", () => {
    const ok = StepInputSchemas.pricing.safeParse({
      dailyRateCents: 500,
      quantity: 2,
      tiers: [{ minDays: 3, percentOffBps: 1000 }],
    });
    expect(ok.success).toBe(true);
    expect(StepInputSchemas.pricing.safeParse({ dailyRateCents: "5", quantity: 1, tiers: [] }).success).toBe(false);
  });

  it("checks handoff time and availability date shapes only (limits are the server's)", () => {
    const handoff = {
      area: "Dundee", pickupArea: "Near the park", zip: "68132", deliveryEnabled: false,
      tripFeeCents: null, roundTripDiscountBps: null, radiusMiles: null, days: null,
      start: null, end: null, capacity: null, installationOffered: false, installationFeeCents: null,
    };
    expect(StepInputSchemas.handoff.safeParse(handoff).success).toBe(true);
    expect(StepInputSchemas.handoff.safeParse({ ...handoff, start: "9am" }).success).toBe(false);
    expect(StepInputSchemas.availability.safeParse({ ranges: [{ startsOn: "2026-12-01", endsOn: "soon" }] }).success).toBe(false);
  });

  it("maps server codes to messages and falls back for unknown ones", () => {
    expect(errorMessage("value_too_high")).toBe(ERROR_MESSAGES.value_too_high);
    expect(errorMessage("connect_required")).toMatch(/payout/i);
    expect(errorMessage("something_new")).toMatch(/try again/i);
  });
});
