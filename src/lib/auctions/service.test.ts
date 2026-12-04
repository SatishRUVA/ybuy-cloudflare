import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type Stripe from "stripe";
import type { CheckoutContext } from "@/lib/payments/schema";
import { mapBidDbError, payAuction, quoteAuction } from "./service";

const AUCTION = "50000000-0000-4000-8000-000000000001";
const LISTING = "40000000-0000-4000-8000-000000000001";
const OFFER_BOOKING = "60000000-0000-4000-8000-000000000001";
const NEW_BOOKING = "60000000-0000-4000-8000-000000000002";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const NOW = Date.parse("2027-03-01T12:00:10Z");
const HOUR = 60 * 60_000;

const offerContext = (o: { status?: string; bookingStatus?: string; sessionStarted?: boolean } = {}) => ({
  auctionId: AUCTION,
  listingId: LISTING,
  startDate: "2027-03-10",
  endDate: "2027-03-12",
  quantity: 1,
  offer: {
    status: o.status ?? "pending",
    expiresAt: new Date(NOW + HOUR).toISOString(),
    dailyRateCents: 450,
    bookingId: OFFER_BOOKING,
  },
  bookingStatus: o.bookingStatus ?? "pending_payment",
  sessionStarted: o.sessionStarted ?? false,
});

const quoteInputs = {
  listingId: LISTING,
  dailyRateCents: 500,
  itemValueCents: 20000,
  totalUnits: 1,
  unitsAvailable: 0,
  discountTiers: [{ minDays: 2, percentOffBps: 1000 }],
  deliveryEnabled: false,
  tripFeeCents: null,
  roundTripDiscountBps: null,
  installationOffered: false,
  installationFeeCents: null,
  deliveryZipCheck: null,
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
    bookingHoldMinutes: 35,
    cancelFullRefundHours: 48,
    holdLeadHours: 24,
  },
};

function checkoutContext(bookingId: string, holdMs: number): CheckoutContext {
  return {
    auctionId: AUCTION,
    booking: {
      id: bookingId,
      status: "pending_payment",
      expiresAt: new Date(NOW + holdMs).toISOString(),
      listingId: LISTING,
      listingTitle: "Folding tables",
      startDate: "2027-03-10",
      endDate: "2027-03-12",
      quantity: 1,
      handoff: "pickup",
      currency: "usd",
      amounts: {
        rentalCents: 900, discountCents: 0, serviceFeeCents: 90, deliveryCents: 0, installationCents: 0,
        protectionCents: 0, taxCents: 69, totalCents: 1059, holdCents: 1500,
      },
    },
    openSession: null,
    attempt: 0,
    customerId: "cus_1",
    renterEmail: "renter@example.com",
    sessionMinutes: 30,
  };
}

function fakes(offer = offerContext(), holdMs = HOUR, startError?: string) {
  // The booking checkout_context returns: the offer's, or the latest rebook's amounts.
  let rebooked: { id: string; amounts: CheckoutContext["booking"]["amounts"]; protection: boolean } | null = null;
  let rebooks = 0;
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === "auction_offer_context") return { data: offer, error: null };
    if (fn === "auction_rebook") {
      rebooks += 1;
      rebooked = {
        id: `60000000-0000-4000-8000-00000000000${rebooks + 1}`,
        amounts: args!.amounts as CheckoutContext["booking"]["amounts"],
        protection: args!.protection as boolean,
      };
      return { data: { id: rebooked.id }, error: null };
    }
    if (fn === "checkout_context") {
      const ctx = checkoutContext(args!.target as string, holdMs);
      if (rebooked && rebooked.id === args!.target) ctx.booking.amounts = rebooked.amounts;
      return { data: ctx, error: null };
    }
    if (fn === "auction_start_payment") {
      if (startError) return { data: null, error: { message: startError } };
      const session = Date.parse(args!.p_session_expires_at as string);
      return { data: { expiresAt: new Date(session + 2 * 60_000).toISOString() }, error: null };
    }
    if (fn === "record_checkout_session") return { data: { id: args?.p_session_id }, error: null };
    return { data: null, error: null };
  });
  const readerRpc = vi.fn(async () => ({ data: quoteInputs, error: null }));
  const create = vi.fn(async (params: Stripe.Checkout.SessionCreateParams) => ({
    id: "cs_test_1",
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
    expires_at: params.expires_at!,
    payment_method_types: ["card"],
    amount_total: params.line_items!.reduce((s, l) => s + l.price_data!.unit_amount! * l.quantity!, 0),
  }));
  const stripe = {
    checkout: { sessions: { create, expire: vi.fn(async () => ({})) } },
    customers: { create: vi.fn() },
  } as unknown as Stripe;
  return { admin: { rpc }, reader: { rpc: readerRpc }, stripe, rpc, readerRpc, create, booking: () => rebooked };
}

const pay = (f: ReturnType<typeof fakes>, req = {}) =>
  payAuction(f.reader, f.admin, f.stripe, RENTER, AUCTION, req, {
    siteUrl: "https://ybuy.test",
    nowMs: NOW,
    today: "2027-03-01",
  });

describe("winner pays", () => {
  it("opens a 30-minute session from now and extends the offer's hold to it, even with 3 minutes left", async () => {
    const f = fakes(offerContext(), 3 * 60_000);
    const r = await pay(f);
    expect(r.ok).toBe(true);
    // No session yet: the booking is always rebooked with exactly this request's extras (none).
    expect(f.booking()).toMatchObject({ id: NEW_BOOKING, protection: false });
    expect(f.rpc).toHaveBeenCalledWith("checkout_context", { target: NEW_BOOKING, renter: RENTER });
    const session = Date.parse("2027-03-01T12:31:00Z");
    expect(f.rpc).toHaveBeenCalledWith("auction_start_payment", {
      target: NEW_BOOKING,
      renter: RENTER,
      p_session_expires_at: new Date(session).toISOString(),
    });
    expect(f.create.mock.calls[0]![0].expires_at).toBe(session / 1000);
  });

  it.each([
    ["hold_ending", "hold_ending"],
    ["offer_expired", "offer_expired"],
  ])("maps a refused start (%s) without creating a session", async (dbCode, apiCode) => {
    const f = fakes(offerContext(), HOUR, dbCode);
    const r = await pay(f);
    expect(!r.ok && r.body.error).toBe(apiCode);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("prices extras at the winning rate with no multi-day discount, then rebooks", async () => {
    const f = fakes();
    const r = await pay(f, { protection: true });
    expect(r.ok).toBe(true);
    const rebook = f.rpc.mock.calls.find(([fn]) => fn === "auction_rebook")![1]!;
    // 2 days × $4.50 = $9.00; protection 10% = $0.90; fee $0.90; tax 7% of $9.90 = $0.69.
    expect(rebook.amounts).toEqual({
      rentalCents: 900, discountCents: 0, serviceFeeCents: 90, deliveryCents: 0, installationCents: 0,
      protectionCents: 90, taxCents: 69, totalCents: 1149, holdCents: 1500,
    });
    expect(f.rpc).toHaveBeenCalledWith("checkout_context", { target: NEW_BOOKING, renter: RENTER });
  });

  it("after Stripe fails with protection, paying again without it removes protection and the amount matches", async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new Error("stripe down"));
    await expect(pay(f, { protection: true })).rejects.toThrow("stripe down");
    expect(f.booking()).toMatchObject({ protection: true, amounts: { protectionCents: 90, totalCents: 1149 } });

    const r = await pay(f, {});
    expect(r.ok).toBe(true);
    expect(f.booking()).toMatchObject({ protection: false, amounts: { protectionCents: 0, totalCents: 1059 } });
    const params = f.create.mock.calls.at(-1)![0];
    const charged = params.line_items!.reduce((s, l) => s + l.price_data!.unit_amount! * l.quantity!, 0);
    expect(charged).toBe(1059);
    expect(params.metadata?.booking_id).toBe(f.booking()!.id);
  });

  it("an open session keeps its amounts: no rebook, and changing extras is locked", async () => {
    const f = fakes(offerContext({ sessionStarted: true }));
    expect(await pay(f, { protection: true })).toMatchObject({ ok: false, body: { error: "extras_locked" } });
    await pay(f, {});
    expect(f.rpc.mock.calls.map(([fn]) => fn)).not.toContain("auction_rebook");
  });

  it("auctions are pickup only", async () => {
    const f = fakes();
    const r = await pay(f, { handoff: "delivery" });
    expect(!r.ok && [r.status, r.body.error]).toEqual([422, "pickup_only"]);
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [offerContext({ sessionStarted: true }), { protection: true }, "extras_locked"],
    [offerContext({ status: "lapsed", bookingStatus: "expired" }), {}, "offer_expired"],
    [offerContext({ status: "paid", bookingStatus: "confirmed" }), {}, "already_paid"],
  ])("rejects %#", async (offer, req, code) => {
    const f = fakes(offer);
    const r = await pay(f, req);
    expect(!r.ok && r.body.error).toBe(code);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("someone without an offer gets no_offer", async () => {
    const f = fakes();
    f.rpc.mockResolvedValueOnce({ data: null, error: { message: "no_offer" } } as never);
    const r = await pay(f);
    expect(!r.ok && [r.status, r.body.error]).toEqual([403, "no_offer"]);
  });
});

describe("winner quote", () => {
  it("prices the chosen extras at the winning rate without booking anything", async () => {
    const f = fakes();
    const r = await quoteAuction(f.reader, f.admin, RENTER, AUCTION, { protection: true }, { today: "2027-03-01" });
    expect(r.ok && r.value.extrasLocked).toBe(false);
    expect(r.ok && r.value.quote?.total.amountCents).toBe(1149);
    expect(f.rpc.mock.calls.map(([fn]) => fn)).toEqual(["auction_offer_context"]);
  });

  it("returns no quote once a session exists (extras are locked)", async () => {
    const f = fakes(offerContext({ sessionStarted: true }));
    const r = await quoteAuction(f.reader, f.admin, RENTER, AUCTION, { protection: true }, { today: "2027-03-01" });
    expect(r).toEqual({ ok: true, value: { quote: null, extrasLocked: true } });
    expect(f.readerRpc).not.toHaveBeenCalled();
  });
});

describe("bid errors", () => {
  it("maps stable codes and passes the server's minimum bid", () => {
    expect(mapBidDbError({ message: "too_low", details: '{"minBidCents":400}' })).toMatchObject({
      status: 409,
      body: { error: "too_low", minBidCents: 400 },
    });
    expect(mapBidDbError({ message: "own_auction" })?.status).toBe(403);
    expect(mapBidDbError({ message: "unpaid_balance" })).toMatchObject({
      status: 409,
      body: { error: "unpaid_balance", payNowUrl: "/payments/due" },
    });
    expect(mapBidDbError({ message: "something else" })).toBeNull();
  });
});
