import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const readerRpc = vi.fn();
const writerRpc = vi.fn();
const getUser = vi.fn();
let reader: unknown;
let writer: unknown;
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: async () => reader }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => writer }));

import type { QuoteInputs } from "@/lib/quote/schema";
import { POST } from "./route";

const LISTING = "30000000-0000-4000-8000-000000000001";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const BOOKING = "60000000-0000-4000-8000-000000000001";
const SLOT_A = "50000000-0000-4000-8000-000000000001";
const SLOT_B = "50000000-0000-4000-8000-000000000002";

const inputs = (o: Partial<QuoteInputs> = {}): QuoteInputs => ({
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
  deliveryZipCheck: { zip: "68132", known: true, withinRadius: true },
  blockedRanges: [],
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
  },
  ...o,
});

const pickup = {
  listingId: LISTING,
  startDate: "2027-03-10",
  endDate: "2027-03-11",
  quantity: 3,
  quoteTotalCents: 1766,
  handoff: "pickup",
};
const delivery = {
  ...pickup,
  quoteTotalCents: 5466,
  handoff: "delivery",
  installation: true,
  delivery: {
    type: "both_ways",
    street: "4812 Dodge St",
    zip: "68132",
    dropOffSlotId: SLOT_A,
    returnSlotId: SLOT_B,
  },
};

async function post(body: unknown) {
  const res = await POST(
    new Request("http://x.test/api/bookings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  readerRpc.mockReset();
  writerRpc.mockReset();
  getUser.mockReset().mockResolvedValue({ data: { user: { id: RENTER } } });
  reader = { rpc: readerRpc, auth: { getUser } };
  writer = { rpc: writerRpc };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-01T15:00:00Z"));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/bookings", () => {
  it("prices on the server and writes the quote amounts with the service role", async () => {
    readerRpc.mockResolvedValueOnce({ data: inputs(), error: null });
    writerRpc.mockResolvedValueOnce({
      data: { id: BOOKING, status: "pending_payment", expiresAt: "2027-03-01T15:15:00Z" },
      error: null,
    });
    const res = await post(delivery);
    expect(res.status).toBe(201);
    expect(readerRpc).toHaveBeenCalledWith("get_quote_inputs", {
      target: LISTING,
      start_date: "2027-03-10",
      end_date: "2027-03-11",
      delivery_zip: "68132",
    });
    const [fn, args] = writerRpc.mock.calls[0]!;
    expect(fn).toBe("create_booking");
    expect(args).toMatchObject({
      renter: RENTER,
      target: LISTING,
      quantity: 3,
      handoff: "delivery",
      installation: true,
      protection: false,
      delivery_type: "both_ways",
      delivery_postal_code: "68132",
      drop_off_slot: SLOT_A,
      return_slot: SLOT_B,
      p_pricing_inputs: { dailyRateCents: 500, discountTiers: [] },
      amounts: {
        rentalCents: 1500,
        discountCents: 0,
        serviceFeeCents: 150,
        deliveryCents: 2700,
        installationCents: 1000,
        protectionCents: 0,
        taxCents: 116,
        totalCents: 5466,
        holdCents: 4500,
      },
    });
    expect(res.json.booking).toEqual({
      id: BOOKING,
      status: "pending_payment",
      expiresAt: "2027-03-01T15:15:00Z",
    });
    expect(res.json.quote.total.amountCents).toBe(5466);
  });

  it("ignores client-sent prices (strict schema)", async () => {
    const res = await post({ ...pickup, totalCents: 1 });
    expect(res.status).toBe(400);
    expect(writerRpc).not.toHaveBeenCalled();
  });

  it("returns a fresh total when pricing changes during booking", async () => {
    readerRpc.mockResolvedValueOnce({ data: inputs(), error: null });
    readerRpc.mockResolvedValueOnce({ data: inputs({ dailyRateCents: 600 }), error: null });
    writerRpc.mockResolvedValueOnce({ data: null, error: { message: "price_changed" } });
    const res = await post(pickup);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: "price_changed",
      quoteTotalCents: 1766,
      newTotalCents: 2119,
    });
  });

  it("returns both totals and requires confirmation when the server quote increased", async () => {
    readerRpc.mockResolvedValueOnce({ data: inputs(), error: null });
    const res = await post({ ...pickup, quoteTotalCents: 1700 });
    expect(res).toMatchObject({
      status: 409,
      json: { error: "price_changed", quoteTotalCents: 1700, newTotalCents: 1766 },
    });
    expect(writerRpc).not.toHaveBeenCalled();
  });

  it.each([1766, 1800])("continues when the new quote is equal to or lower than the accepted amount %i", async (quoteTotalCents) => {
    readerRpc.mockResolvedValueOnce({ data: inputs(), error: null });
    writerRpc.mockResolvedValueOnce({
      data: { id: BOOKING, status: "pending_payment", expiresAt: "2027-03-01T15:15:00Z" },
      error: null,
    });
    const res = await post({ ...pickup, quoteTotalCents });
    expect(res.status).toBe(201);
    expect(res.json.quote.total.amountCents).toBe(1766);
  });

  it("401 when signed out", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await post(pickup)).status).toBe(401);
    expect(writerRpc).not.toHaveBeenCalled();
  });

  it("400 for delivery without an address", async () => {
    const res = await post({ ...pickup, handoff: "delivery" });
    expect(res).toMatchObject({ status: 400, json: { error: "address_required" } });
  });

  it("returns quote rejections without writing (outside the delivery area)", async () => {
    readerRpc.mockResolvedValueOnce({
      data: inputs({ deliveryZipCheck: { zip: "68132", known: true, withinRadius: false } }),
      error: null,
    });
    const res = await post(delivery);
    expect(res).toMatchObject({ status: 409, json: { error: "outside_delivery_area" } });
    expect(writerRpc).not.toHaveBeenCalled();
  });

  it.each([
    ["own_listing", 403],
    ["slot_full", 409],
    ["insufficient_quantity", 409],
    ["listing_not_found", 404],
    ["unpaid_balance", 409],
  ] as const)("maps create_booking %s to %i", async (code, status) => {
    readerRpc.mockResolvedValueOnce({ data: inputs(), error: null });
    writerRpc.mockResolvedValueOnce({
      data: null,
      error: {
        message: code,
        details: code === "insufficient_quantity" ? '{"unitsAvailable": 1}' : null,
      },
    });
    const res = await post(pickup);
    expect(res.status).toBe(status);
    expect(res.json.error).toBe(code);
    if (code === "insufficient_quantity") expect(res.json.unitsAvailable).toBe(1);
    if (code === "unpaid_balance") expect(res.json.payNowUrl).toBe("/payments/due");
  });

  it("502 on unexpected database errors, 503 without a service client", async () => {
    readerRpc.mockResolvedValueOnce({ data: inputs(), error: null });
    writerRpc.mockResolvedValueOnce({ data: null, error: { message: "connection reset" } });
    expect((await post(pickup)).status).toBe(502);
    writer = null;
    expect((await post(pickup)).status).toBe(503);
  });
});
