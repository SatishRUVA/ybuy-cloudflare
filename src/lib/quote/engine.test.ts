import { computeQuote, deliveryPrice, quoteAmounts } from "./engine";
import type { DeliveryType, Quote, QuoteExtras, QuoteInputs } from "./schema";

const LISTING = "30000000-0000-4000-8000-000000000001";
const TODAY = "2027-03-01";

/** $5/day, 3 units, trip $15 (10% round-trip discount), installation $10; fee 10%, tax 7%. */
function inputs(overrides: Partial<QuoteInputs> = {}, config: Partial<QuoteInputs["config"]> = {}) {
  return {
    listingId: LISTING,
    dailyRateCents: 500,
    itemValueCents: 20000,
    totalUnits: 3,
    unitsAvailable: 3,
    discountTiers: [],
    deliveryEnabled: true,
    tripFeeCents: 1500,
    roundTripDiscountBps: 1000,
    installationOffered: true,
    installationFeeCents: 1000,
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

function quote(
  handoff: "pickup" | "delivery",
  extras: QuoteExtras | undefined,
  data: QuoteInputs = inputs(),
) {
  return computeQuote(
    data,
    {
      listingId: LISTING,
      startDate: "2027-03-10",
      endDate: "2027-03-11",
      quantity: 3,
      handoff,
      extras,
    },
    TODAY,
  );
}
function ok(result: ReturnType<typeof quote>): Quote {
  if (!result.ok) throw new Error(`expected a quote, got ${JSON.stringify(result.body)}`);
  return result.quote;
}
const amount = (q: Quote, kind: string) => q.lines.find((l) => l.kind === kind)?.amountCents;

describe("extras: every combination", () => {
  // Rental 1500 + fee 150 + tax 116 (7% of 1650; delivery, installation, protection untaxed).
  // Protection = 10% of 1500 = 150. Delivery: one trip 1500; both ways 3000 − 10% = 2700.
  const cases: [
    string,
    "pickup" | "delivery",
    DeliveryType | undefined,
    boolean,
    boolean,
    { delivery?: number; installation?: number; protection?: number; total: number },
  ][] = [
    ["pickup", "pickup", undefined, false, false, { total: 1766 }],
    ["pickup + protection", "pickup", undefined, false, true, { protection: 150, total: 1916 }],
    ["drop-off", "delivery", "drop_off", false, false, { delivery: 1500, total: 3266 }],
    [
      "drop-off + installation",
      "delivery",
      "drop_off",
      true,
      false,
      { delivery: 1500, installation: 1000, total: 4266 },
    ],
    [
      "drop-off + protection",
      "delivery",
      "drop_off",
      false,
      true,
      { delivery: 1500, protection: 150, total: 3416 },
    ],
    [
      "drop-off + installation + protection",
      "delivery",
      "drop_off",
      true,
      true,
      { delivery: 1500, installation: 1000, protection: 150, total: 4416 },
    ],
    ["return pickup", "delivery", "return_pickup", false, false, { delivery: 1500, total: 3266 }],
    [
      "return pickup + protection",
      "delivery",
      "return_pickup",
      false,
      true,
      { delivery: 1500, protection: 150, total: 3416 },
    ],
    ["both ways", "delivery", "both_ways", false, false, { delivery: 2700, total: 4466 }],
    [
      "both ways + installation",
      "delivery",
      "both_ways",
      true,
      false,
      { delivery: 2700, installation: 1000, total: 5466 },
    ],
    [
      "both ways + protection",
      "delivery",
      "both_ways",
      false,
      true,
      { delivery: 2700, protection: 150, total: 4616 },
    ],
    [
      "both ways + installation + protection",
      "delivery",
      "both_ways",
      true,
      true,
      { delivery: 2700, installation: 1000, protection: 150, total: 5616 },
    ],
  ];

  it.each(cases)("%s", (_name, handoff, deliveryType, installation, protection, want) => {
    const q = ok(quote(handoff, { deliveryType, installation, protection }));
    expect(amount(q, "rental")).toBe(1500);
    expect(amount(q, "service_fee")).toBe(150);
    expect(amount(q, "tax")).toBe(116);
    expect(amount(q, "delivery")).toBe(want.delivery);
    expect(amount(q, "installation")).toBe(want.installation);
    expect(amount(q, "protection")).toBe(want.protection);
    expect(q.total.amountCents).toBe(want.total);
    expect(q.lines.reduce((s, l) => s + l.amountCents, 0)).toBe(want.total);
    expect(q.lines.every((l) => !l.isFromPrice)).toBe(true);
    expect(q.hold.amountCents).toBe(4500); // 1500 per unit × 3 units
    expect(q.extras).toEqual({ deliveryType: deliveryType ?? null, installation, protection });
  });

  it("protection is off by default and still offered with its config price", () => {
    const q = ok(quote("pickup", undefined));
    expect(amount(q, "protection")).toBeUndefined();
    expect(q.offers.protection).toEqual({ amountCents: 150, coverageCents: 15000 });
    expect(q.offers.installation).toEqual({ amountCents: 1000 });
    expect(q.offers.delivery).toEqual({
      tripFeeCents: 1500,
      dropOffCents: 1500,
      returnPickupCents: 1500,
      bothWaysCents: 2700,
      roundTripDiscountBps: 1000,
    });
    expect(q.holdMinutes).toBe(15);
    expect(q.policy).toEqual({ freeCancellationBy: "2027-03-08", holdLeadHours: 24 });
  });

  it("protection is priced on the rental after the multi-day discount", () => {
    const q = ok(
      computeQuote(
        inputs({ discountTiers: [{ minDays: 3, percentOffBps: 500 }] }),
        {
          listingId: LISTING,
          startDate: "2027-03-10",
          endDate: "2027-03-13",
          quantity: 1,
          handoff: "pickup",
          extras: { protection: true },
        },
        TODAY,
      ),
    );
    // 1500 − 75 = 1425 → protection 142.5 → 143 (halves up)
    expect(amount(q, "protection")).toBe(143);
  });
});

describe("delivery pricing", () => {
  it("both ways has no discount unless the owner set one", () => {
    expect(deliveryPrice(1500, "both_ways", null)).toBe(3000);
    expect(deliveryPrice(1500, "both_ways", 1000)).toBe(2700);
    expect(deliveryPrice(1500, "drop_off", 1000)).toBe(1500);
    const q = ok(
      quote("delivery", { deliveryType: "both_ways" }, inputs({ roundTripDiscountBps: null })),
    );
    expect(amount(q, "delivery")).toBe(3000);
    expect(q.lines.find((l) => l.kind === "delivery")?.detail).toBe("2 trips at $15.00");
  });

  it("without a delivery type the listing card keeps the one-trip 'from' price", () => {
    const q = ok(quote("delivery", undefined));
    const line = q.lines.find((l) => l.kind === "delivery");
    expect(line).toMatchObject({ amountCents: 1500, isFromPrice: true });
  });

  it("rejects a trip fee above the configured max", () => {
    const r = quote(
      "delivery",
      { deliveryType: "drop_off" },
      inputs({}, { maxDeliveryFeeCents: 1000 }),
    );
    expect(r).toMatchObject({
      ok: false,
      status: 400,
      body: { error: "delivery_unavailable", reason: "trip_fee_over_max" },
    });
  });

  it("a round-trip listing charges its one fee for both ways and refuses one-way delivery", () => {
    const data = inputs({ deliveryRoundTrip: true, roundTripDiscountBps: null });
    const q = ok(quote("delivery", { deliveryType: "both_ways" }, data));
    expect(amount(q, "delivery")).toBe(1500);
    expect(JSON.stringify(q)).toContain('"bothWaysCents":1500');
    expect(quote("delivery", { deliveryType: "drop_off" }, data)).toMatchObject({
      ok: false,
      status: 400,
      body: { error: "delivery_unavailable", reason: "round_trip_only" },
    });
  });
});

describe("listing rules (bookingRuleError)", () => {
  it("refuses dates the server says break a listing rule", () => {
    expect(quote("pickup", undefined, inputs({ bookingRuleError: "outside_window" }))).toMatchObject({
      ok: false,
      status: 409,
      body: { error: "dates_unavailable", reason: "outside_window" },
    });
    expect(ok(quote("pickup", undefined, inputs({ bookingRuleError: null })))).toBeTruthy();
  });
});

describe("tax base from config", () => {
  it("adds protection and installation only when config says so", () => {
    const q = ok(
      quote(
        "delivery",
        { deliveryType: "drop_off", installation: true, protection: true },
        inputs({}, { taxIncludesProtection: true, taxIncludesInstallation: true }),
      ),
    );
    // 1650 + 150 + 1000 = 2800 → 196
    expect(amount(q, "tax")).toBe(196);
    expect(q.lines.find((l) => l.kind === "tax")?.detail).toBe(
      "7% on the rental and service fee, plus protection and installation ($28.00)",
    );
  });

  it("includes delivery when the tax base does", () => {
    const q = ok(
      quote(
        "delivery",
        { deliveryType: "both_ways" },
        inputs({}, { taxBase: "rental_service_fee_and_delivery" }),
      ),
    );
    // 1650 + 2700 = 4350 → 304.5 → 305
    expect(amount(q, "tax")).toBe(305);
  });
});

describe("extras validation", () => {
  it("rejects delivery options on pickup", () => {
    expect(quote("pickup", { deliveryType: "drop_off" })).toMatchObject({
      ok: false,
      status: 400,
      body: { error: "invalid_request" },
    });
    expect(quote("pickup", { installation: true })).toMatchObject({ ok: false, status: 400 });
  });

  it("rejects installation the owner doesn't offer or without a drop-off leg", () => {
    expect(
      quote(
        "delivery",
        { deliveryType: "drop_off", installation: true },
        inputs({ installationOffered: false, installationFeeCents: null }),
      ),
    ).toMatchObject({ ok: false, status: 400, body: { error: "installation_unavailable" } });
    expect(quote("delivery", { deliveryType: "return_pickup", installation: true })).toMatchObject({
      ok: false,
      body: {
        error: "installation_unavailable",
        message: "Installation needs a drop-off delivery.",
      },
    });
  });

  it("checks the delivery ZIP against the radius facts from the server", () => {
    const zip = (known: boolean, withinRadius: boolean) =>
      quote(
        "delivery",
        { deliveryType: "drop_off", deliveryZip: "68132" },
        inputs({ deliveryZipCheck: { zip: "68132", known, withinRadius } }),
      );
    expect(zip(false, false)).toMatchObject({
      ok: false,
      status: 400,
      body: { error: "unknown_zip" },
    });
    expect(zip(true, false)).toMatchObject({
      ok: false,
      status: 409,
      body: { error: "outside_delivery_area" },
    });
    expect(zip(true, true).ok).toBe(true);
    // A ZIP the server didn't check counts as unknown (fail closed).
    expect(quote("delivery", { deliveryType: "drop_off", deliveryZip: "68132" })).toMatchObject({
      ok: false,
      body: { error: "unknown_zip" },
    });
  });
});

describe("quoteAmounts", () => {
  it("splits a quote into booking columns that add up to the total", () => {
    const q = ok(
      quote("delivery", { deliveryType: "both_ways", installation: true, protection: true }),
    );
    const a = quoteAmounts(q);
    expect(a).toEqual({
      rentalCents: 1500,
      discountCents: 0,
      serviceFeeCents: 150,
      deliveryCents: 2700,
      installationCents: 1000,
      protectionCents: 150,
      taxCents: 116,
      totalCents: 5616,
      holdCents: 4500,
    });
    expect(
      a.rentalCents -
        a.discountCents +
        a.serviceFeeCents +
        a.deliveryCents +
        a.installationCents +
        a.protectionCents +
        a.taxCents,
    ).toBe(a.totalCents);
  });
});
