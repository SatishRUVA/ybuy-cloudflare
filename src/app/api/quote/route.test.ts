import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
let client: unknown;
vi.mock("@/lib/supabase/anon", () => ({ getSupabaseAnonClient: () => client }));

import type { Quote, QuoteInputs } from "@/lib/quote/schema";
import { POST } from "./route";

const LISTING = "30000000-0000-4000-8000-000000000001";
const TODAY = "2027-03-01";

/** Config mirrors realistic values so the numbers are easy to check by hand. */
function inputs(overrides: Partial<QuoteInputs> = {}, config: Partial<QuoteInputs["config"]> = {}) {
  return {
    listingId: LISTING,
    dailyRateCents: 500,
    itemValueCents: 20000,
    totalUnits: 5,
    unitsAvailable: 5,
    discountTiers: [
      { minDays: 3, percentOffBps: 500 },
      { minDays: 7, percentOffBps: 1000 },
      { minDays: 28, percentOffBps: 2000 },
    ],
    deliveryEnabled: true,
    tripFeeCents: 1500,
    roundTripDiscountBps: null,
    installationOffered: false,
    installationFeeCents: null,
    deliveryZipCheck: null,
    blockedRanges: [],
    ...overrides,
    config: {
      serviceFeeBps: 1000,
      taxRateBps: 700,
      taxBase: "rental_and_service_fee",
      taxIncludesProtection: false,
      taxIncludesInstallation: false,
      holdAmountCents: 1500,
      maxRentalDays: 30,
      maxDeliveryFeeCents: 2500,
      protectionRateBps: 1000,
      serviceFeeMinCents: 0,
      protectionOffered: true,
      protectionPricingMode: "rental_bps" as const,
      protectionItemValueBps: 300,
      protectionMinCents: 500,
      damageWaiverDeductibleCents: 5000,
      protectionCoverageCents: 15000,
      bookingHoldMinutes: 15,
      cancelFullRefundHours: 48,
      holdLeadHours: 24,
      ...config,
    },
  } satisfies QuoteInputs;
}

type Body = {
  listingId?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  quantity?: unknown;
  handoff?: unknown;
  [k: string]: unknown;
};
const req = (body: Partial<Body> = {}): Body => ({
  listingId: LISTING,
  startDate: "2027-03-10",
  endDate: "2027-03-10",
  quantity: 1,
  handoff: "pickup",
  ...body,
});

async function post(body: unknown, raw = false) {
  const res = await POST(
    new Request("http://x.test/api/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: raw ? (body as string) : JSON.stringify(body),
    }),
  );
  return { status: res.status, headers: res.headers, json: await res.json() };
}

async function quote(body: Partial<Body>, data: QuoteInputs = inputs()) {
  rpc.mockResolvedValueOnce({ data, error: null });
  const res = await post(req(body));
  expect(res.status).toBe(200);
  return res.json as Quote;
}

const amount = (q: Quote, kind: string) => q.lines.find((l) => l.kind === kind)?.amountCents;
const sumLines = (q: Quote) => q.lines.reduce((s, l) => s + l.amountCents, 0);
/** Return date for an n-day rental picked up 2027-03-10 (days = return − pickup). */
const endFor = (days: number) =>
  new Date(Date.parse("2027-03-10T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);

beforeEach(() => {
  rpc.mockReset();
  client = { rpc };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T15:00:00Z`));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/quote: line items", () => {
  it("1 day, pickup: rental, service fee and tax; hold separate; no-store", async () => {
    rpc.mockResolvedValueOnce({ data: inputs(), error: null });
    const res = await post(req());
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(rpc).toHaveBeenCalledWith("get_quote_inputs", {
      target: LISTING,
      start_date: "2027-03-10",
      end_date: "2027-03-10",
    });
    const q = res.json as Quote;
    expect(q.days).toBe(1);
    expect(q.lines).toEqual([
      {
        kind: "rental",
        label: "Rental · 1 unit · 1 day",
        detail: "$5.00 per unit per day",
        amountCents: 500,
        isFromPrice: false,
      },
      {
        kind: "service_fee",
        label: "Service fee",
        detail: "10% of the rental",
        amountCents: 50,
        isFromPrice: false,
      },
      {
        kind: "tax",
        label: "Estimated tax",
        detail: "7% on the rental and service fee ($5.50)",
        // 550 × 7% = 38.5 → 39 (half up)
        amountCents: 39,
        isFromPrice: false,
      },
    ]);
    expect(q.total).toEqual({ label: "Estimated total", amountCents: 589 });
    expect(q.hold).toEqual({ label: "Refundable hold", amountCents: 1500 });
  });

  it("labels quantity and days in the rental line", async () => {
    const q = await quote({ quantity: 3 });
    expect(q.lines[0]).toMatchObject({
      label: "Rental · 3 units · 1 day",
      detail: "$5.00 per unit per day",
      amountCents: 1500,
    });
    const q2 = await quote({ quantity: 2, endDate: endFor(2) });
    expect(q2.lines[0]?.label).toBe("Rental · 2 units · 2 days");
    expect(amount(q2, "rental")).toBe(2000);
  });

  it.each([
    ["same-day return", "2027-03-10", "2027-03-10", 1],
    ["next-day return", "2027-11-25", "2027-11-26", 1],
    ["two nights", "2027-03-10", "2027-03-12", 2],
    ["a week", "2027-03-10", "2027-03-17", 7],
  ])("days = return − pickup, minimum 1 (%s)", async (_, startDate, endDate, days) => {
    const q = await quote({ startDate, endDate });
    expect(q.days).toBe(days);
    expect(amount(q, "rental")).toBe(500 * days);
  });

  it("7 days (Mar 10 → Mar 17): discount line; service fee on the discounted rental", async () => {
    const q = await quote({ endDate: endFor(7) });
    expect(q.days).toBe(7);
    expect(q.lines.map((l) => l.kind)).toEqual(["rental", "discount", "service_fee", "tax"]);
    expect(q.lines[1]).toEqual({
      kind: "discount",
      label: "Multi-day discount",
      detail: "10% off for 7+ days",
      amountCents: -350,
      isFromPrice: false,
    });
    expect(amount(q, "rental")).toBe(3500);
    expect(amount(q, "service_fee")).toBe(315); // 10% of 3150
    expect(amount(q, "tax")).toBe(243); // 7% of 3465 = 242.55
    expect(q.total.amountCents).toBe(3708);
  });

  it("3 units with delivery: flat trip fee, marked as a from-price and taxed per config", async () => {
    const q = await quote({ quantity: 3, handoff: "delivery" });
    expect(q.lines.find((l) => l.kind === "delivery")).toEqual({
      kind: "delivery",
      label: "Delivery",
      detail: "Starting fee for one trip; confirmed on the next page",
      amountCents: 1500,
      isFromPrice: true,
    });
    expect(amount(q, "service_fee")).toBe(150);
    expect(amount(q, "tax")).toBe(116); // 7% of 1650 (delivery not taxed) = 115.5
    expect(q.total.amountCents).toBe(3266);
  });

  it("charges the delivery fee once, regardless of units or days", async () => {
    const q = await quote({ quantity: 4, endDate: endFor(5), handoff: "delivery" });
    expect(amount(q, "delivery")).toBe(1500);
  });

  it("pickup never includes a delivery line", async () => {
    const q = await quote({ handoff: "pickup" });
    expect(q.lines.some((l) => l.kind === "delivery")).toBe(false);
  });
});

describe("POST /api/quote: discount tiers", () => {
  it.each([
    [1, null, 0],
    [2, null, 0],
    [3, "5% off for 3+ days", 75], // 1500 × 5%
    [6, "5% off for 3+ days", 150], // 3000 × 5%
    [7, "10% off for 7+ days", 350],
    [27, "10% off for 7+ days", 1350],
    [28, "20% off for 28+ days", 2800],
    [30, "20% off for 28+ days", 3000],
  ])("%i day(s) → %s", async (days, detail, discount) => {
    const q = await quote({ endDate: endFor(days) });
    const line = q.lines.find((l) => l.kind === "discount");
    if (detail === null) {
      expect(line).toBeUndefined();
    } else {
      expect(line?.detail).toBe(detail);
      expect(line?.amountCents).toBe(-discount);
    }
  });

  it("uses the highest reached tier even when tiers arrive unordered", async () => {
    const q = await quote(
      { endDate: endFor(10) },
      inputs({
        discountTiers: [
          { minDays: 7, percentOffBps: 1000 },
          { minDays: 2, percentOffBps: 300 },
        ],
      }),
    );
    expect(q.lines.find((l) => l.kind === "discount")?.detail).toBe("10% off for 7+ days");
  });

  it("no tiers → no discount line", async () => {
    const q = await quote({ endDate: endFor(14) }, inputs({ discountTiers: [] }));
    expect(q.lines.some((l) => l.kind === "discount")).toBe(false);
  });
});

describe("POST /api/quote: rounding", () => {
  it("rounds each percentage half up to the cent", async () => {
    // rate 333 × 7 = 2331; 10% = 233.1 → 233; fee 10% of 2098 = 209.8 → 210
    const q = await quote({ endDate: endFor(7) }, inputs({ dailyRateCents: 333 }));
    expect(amount(q, "discount")).toBe(-233);
    expect(amount(q, "service_fee")).toBe(210);
  });

  it("rounds an exact half cent up", async () => {
    // 5 × 10% = 0.5 → 1; tax 0 bps
    const q = await quote({}, inputs({ dailyRateCents: 5 }, { taxRateBps: 0 }));
    expect(amount(q, "service_fee")).toBe(1);
    expect(amount(q, "tax")).toBe(0);
    // 4 × 10% = 0.4 → 0
    const q2 = await quote({}, inputs({ dailyRateCents: 4 }));
    expect(amount(q2, "service_fee")).toBe(0);
  });

  it("the total is always the sum of the rounded lines", async () => {
    for (const [rate, qty, days, handoff] of [
      [333, 1, 7, "pickup"],
      [999, 7, 29, "delivery"],
      [101, 3, 3, "delivery"],
      [12345, 999, 30, "pickup"],
    ] as const) {
      const q = await quote(
        { quantity: qty, endDate: endFor(days), handoff },
        inputs({ dailyRateCents: rate, unitsAvailable: 999 }),
      );
      expect(q.total.amountCents).toBe(sumLines(q));
      expect(Number.isInteger(q.total.amountCents)).toBe(true);
    }
  });
});

describe("POST /api/quote: tax base from config", () => {
  it.each([
    ["rental", "7% on the rental ($15.00)", 105], // 1500 → 105
    ["rental_and_service_fee", "7% on the rental and service fee ($16.50)", 116], // 1650 → 115.5
    [
      "rental_service_fee_and_delivery",
      "7% on the rental, service fee and delivery ($31.50)",
      221, // 3150 → 220.5
    ],
  ] as const)("%s", async (taxBase, detail, tax) => {
    const q = await quote({ quantity: 3, handoff: "delivery" }, inputs({}, { taxBase }));
    const line = q.lines.find((l) => l.kind === "tax");
    expect(line?.detail).toBe(detail);
    expect(line?.amountCents).toBe(tax);
  });

  it("uses the configured rate (0% shows a zero line)", async () => {
    const q = await quote({}, inputs({}, { taxRateBps: 0 }));
    expect(q.lines.find((l) => l.kind === "tax")).toMatchObject({ amountCents: 0 });
  });
});

describe("POST /api/quote: hold", () => {
  it("is returned separately and never changes the total", async () => {
    const a = await quote({}, inputs({}, { holdAmountCents: 5000 }));
    const b = await quote({}, inputs({}, { holdAmountCents: 25000 }));
    expect(a.hold.amountCents).toBe(5000);
    expect(b.hold.amountCents).toBe(25000);
    expect(a.total).toEqual(b.total);
    expect(a.lines.some((l) => /hold/i.test(l.label))).toBe(false);
  });

  it("is per unit: the hold is multiplied by the units booked", async () => {
    const q = await quote({ quantity: 3 });
    expect(q.hold.amountCents).toBe(4500);
  });
});

describe("POST /api/quote: invalid requests", () => {
  it.each([
    ["malformed date", { startDate: "10/03/2027" }],
    ["impossible date", { endDate: "2027-02-30" }],
    ["quantity 0", { quantity: 0 }],
    ["fractional quantity", { quantity: 1.5 }],
    ["quantity as string", { quantity: "2" }],
    ["unknown handoff", { handoff: "drone" }],
    ["bad listing id", { listingId: "abc" }],
    ["unknown field", { priceCents: 1 }],
  ])("400 for %s, without touching the database", async (_, body) => {
    const res = await post(req(body));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("invalid_request");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("400 for a non-JSON body", async () => {
    const res = await post("not json", true);
    expect(res.status).toBe(400);
  });

  it.each([
    ["end_before_start", { startDate: "2027-03-12", endDate: "2027-03-10" }],
    ["start_in_past", { startDate: "2027-02-27", endDate: "2027-03-02" }],
    ["too_long", { endDate: endFor(31) }],
  ])("400 invalid_dates (%s)", async (reason, body) => {
    rpc.mockResolvedValueOnce({ data: inputs(), error: null });
    const res = await post(req(body));
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ error: "invalid_dates", reason });
  });

  it("accepts yesterday (UTC) so US evenings still work, and the max length exactly", async () => {
    await quote({ startDate: "2027-02-28", endDate: "2027-02-28" });
    await quote({ endDate: endFor(30) });
  });

  it("400 delivery_unavailable when the owner doesn't deliver", async () => {
    rpc.mockResolvedValueOnce({
      data: inputs({ deliveryEnabled: false, tripFeeCents: null }),
      error: null,
    });
    const res = await post(req({ handoff: "delivery" }));
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("delivery_unavailable");
  });
});

describe("POST /api/quote: availability", () => {
  it("409 dates_unavailable with the blocked ranges", async () => {
    const blockedRanges = [{ startsOn: "2027-03-09", endsOn: "2027-03-11" }];
    rpc.mockResolvedValueOnce({ data: inputs({ blockedRanges }), error: null });
    const res = await post(req());
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ error: "dates_unavailable", blockedRanges });
  });

  it("409 insufficient_quantity when asking for more units than are free", async () => {
    rpc.mockResolvedValueOnce({ data: inputs({ unitsAvailable: 2 }), error: null });
    const res = await post(req({ quantity: 3 }));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: "insufficient_quantity",
      unitsAvailable: 2,
      message: "Only 2 units available for these dates.",
    });
  });

  it("accepts exactly the free quantity", async () => {
    const q = await quote({ quantity: 2 }, inputs({ unitsAvailable: 2 }));
    expect(q.unitsAvailable).toBe(2);
  });

  it("409 sold_out when no units are free", async () => {
    rpc.mockResolvedValueOnce({ data: inputs({ unitsAvailable: 0 }), error: null });
    const res = await post(req());
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ error: "sold_out", unitsAvailable: 0 });
  });

  it("404 when the listing isn't published or doesn't exist", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    const res = await post(req());
    expect(res.status).toBe(404);
    expect(res.json.error).toBe("listing_not_found");
  });
});

describe("POST /api/quote: infrastructure", () => {
  it("502 when the database fails, without leaking the error", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "relation secret_table" } });
    const res = await post(req());
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.json)).not.toContain("secret_table");
  });

  it("502 when the database returns an unexpected shape", async () => {
    rpc.mockResolvedValueOnce({ data: { dailyRateCents: "free" }, error: null });
    expect((await post(req())).status).toBe(502);
  });

  it("503 when Supabase isn't configured", async () => {
    client = null;
    expect((await post(req())).status).toBe(503);
  });
});

describe("POST /api/quote: Phase 9b pricing config", () => {
  it("applies the minimum service fee only below the threshold", async () => {
    // 1 day at $5.00: 10% = 50 < 150 minimum.
    const low = await quote({}, inputs({}, { serviceFeeMinCents: 150 }));
    expect(amount(low, "service_fee")).toBe(150);
    expect(low.lines.find((l) => l.kind === "service_fee")?.detail).toBe("Minimum service fee");
    expect(low.total.amountCents).toBe(sumLines(low));
    // 5 units x 4 days x $5.00 = 10 000 before discount; the % fee is above the minimum.
    const high = await quote({ quantity: 5, endDate: "2027-03-14" }, inputs({}, { serviceFeeMinCents: 150 }));
    expect(amount(high, "service_fee")).toBeGreaterThan(150);
    expect(high.lines.find((l) => l.kind === "service_fee")?.detail).toMatch(/of the rental/);
  });

  it("returns the hold tier picked by the server", async () => {
    const q = await quote({}, inputs({}, { holdAmountCents: 1500 }));
    expect(q.hold.amountCents).toBe(1500);
  });

  it("returns liability with and without protection", async () => {
    const q = await quote({}, inputs({ itemValueCents: 20000 }, { damageWaiverDeductibleCents: 5000 }));
    expect(q.liability).toEqual({
      declaredValueCents: 20000,
      withoutProtectionMaxCents: 20000,
      withProtectionMaxCents: 5000,
    });
    expect(q.protection).toMatchObject({ available: true, deductibleCents: 5000, coverageCents: 15000 });
  });

  it("hides protection (withProtectionMaxCents null) at item value = deductible, offers it at +1", async () => {
    const at = await quote({}, inputs({ itemValueCents: 5000 }));
    expect(at.protection.available).toBe(false);
    expect(at.offers.protection).toBeNull();
    expect(at.liability.withProtectionMaxCents).toBeNull();
    const above = await quote({}, inputs({ itemValueCents: 5001 }));
    expect(above.protection.available).toBe(true);
    expect(above.liability.withProtectionMaxCents).toBe(5000);
  });

  it("the kill switch hides protection and rejects protection=true", async () => {
    const q = await quote({}, inputs({}, { protectionOffered: false }));
    expect(q.protection.available).toBe(false);
    rpc.mockResolvedValueOnce({ data: inputs({}, { protectionOffered: false }), error: null });
    const res = await post(req({ extras: { protection: true } }));
    expect(res.status).toBe(400);
    expect((res.json as { error: string }).error).toBe("protection_unavailable");
  });

  it("prices protection by rental (today's rule) or by item value with a minimum", async () => {
    const rental = await quote({ extras: { protection: true } }, inputs({}, { protectionRateBps: 1000 }));
    expect(amount(rental, "protection")).toBe(50);
    const byValue = (itemValueCents: number) =>
      quote(
        { extras: { protection: true } },
        inputs({ itemValueCents }, { protectionPricingMode: "item_value_bps", protectionItemValueBps: 300, protectionMinCents: 500 }),
      );
    expect(amount(await byValue(100_000), "protection")).toBe(3000); // 3% of $1,000
    expect(amount(await byValue(10_000), "protection")).toBe(500); // 3% = 300 → minimum 500
  });
});
