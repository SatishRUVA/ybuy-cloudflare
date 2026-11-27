import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type Stripe from "stripe";
import { buildCheckoutSessionParams, checkoutSessionExpiry, startCheckout } from "./checkout";
import type { CheckoutContext } from "./schema";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const NOW = Date.parse("2027-03-01T12:00:10Z");
const HOLD_MS = 35 * 60_000;

// "Both ways + installation" quote from Phase 4a with a discount and protection added.
const amounts = {
  rentalCents: 9000,
  discountCents: 900,
  serviceFeeCents: 900,
  deliveryCents: 2700,
  installationCents: 1000,
  protectionCents: 810,
  taxCents: 567,
  totalCents: 14077,
  holdCents: 1500,
};

const context = (o: Partial<CheckoutContext> = {}, b: Partial<CheckoutContext["booking"]> = {}): CheckoutContext => ({
  booking: {
    id: BOOKING,
    status: "pending_payment",
    expiresAt: new Date(NOW + HOLD_MS).toISOString(),
    listingId: "30000000-0000-4000-8000-000000000001",
    listingTitle: "Folding tables",
    startDate: "2027-03-10",
    endDate: "2027-03-11",
    quantity: 3,
    handoff: "delivery",
    currency: "usd",
    amounts,
    ...b,
  },
  openSession: null,
  attempt: 0,
  customerId: "cus_1",
  renterEmail: "renter@example.com",
  sessionMinutes: 30,
  ...o,
});

function fakes(ctx: CheckoutContext, amountTotal?: number, methods: string[] = ["card"]) {
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === "checkout_context") return { data: ctx, error: null };
    if (fn === "record_checkout_session") return { data: { id: args?.p_session_id }, error: null };
    return { data: null, error: null };
  });
  const create = vi.fn(async (params: Stripe.Checkout.SessionCreateParams) => ({
    id: "cs_test_1",
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
    expires_at: params.expires_at!,
    payment_method_types: methods,
    amount_total:
      amountTotal ??
      params.line_items!.reduce((s, l) => s + l.price_data!.unit_amount! * l.quantity!, 0),
  }));
  const expire = vi.fn(async () => ({}));
  const customers = vi.fn(async () => ({ id: "cus_new" }));
  const stripe = {
    checkout: { sessions: { create, expire } },
    customers: { create: customers },
  } as unknown as Stripe;
  return { db: { rpc }, stripe, rpc, create, expire, customers };
}

const run = (f: ReturnType<typeof fakes>, nowMs = NOW) =>
  startCheckout(f.db, f.stripe, RENTER, BOOKING, { siteUrl: "https://ybuy.test/", nowMs });

describe("session amounts", () => {
  it("line items reproduce the quote snapshot exactly (discount folded into rental)", () => {
    const p = buildCheckoutSessionParams(
      { ...context(), customerId: "cus_1" },
      { siteUrl: "https://ybuy.test", expiresAt: 1 },
    );
    const lines = p.line_items!.map((l) => [l.price_data!.product_data!.name, l.price_data!.unit_amount]);
    expect(lines).toEqual([
      ["Folding tables", 8100],
      ["Service fee", 900],
      ["Delivery", 2700],
      ["Setup & installation", 1000],
      ["Damage protection", 810],
      ["Tax", 567],
    ]);
    expect(p.line_items!.every((l) => l.quantity === 1 && l.price_data!.currency === "usd")).toBe(true);
    expect(lines.reduce((s, [, c]) => s + Number(c), 0)).toBe(amounts.totalCents);
    expect(p).toMatchObject({
      mode: "payment",
      customer: "cus_1",
      client_reference_id: BOOKING,
      metadata: { booking_id: BOOKING },
      payment_intent_data: {
        setup_future_usage: "off_session",
        transfer_group: `booking_${BOOKING}`,
      },
      success_url: `https://ybuy.test/bookings/${BOOKING}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `https://ybuy.test/bookings/${BOOKING}/cancelled`,
    });
  });

  it("omits zero parts (pickup, no extras)", () => {
    const p = buildCheckoutSessionParams(
      {
        ...context({}, {
          amounts: { ...amounts, discountCents: 0, deliveryCents: 0, installationCents: 0, protectionCents: 0, totalCents: 10467 },
        }),
        customerId: "cus_1",
      },
      { siteUrl: "https://ybuy.test", expiresAt: 1 },
    );
    expect(p.line_items!.map((l) => l.price_data!.product_data!.name)).toEqual([
      "Folding tables",
      "Service fee",
      "Tax",
    ]);
  });
});

describe("hold and session expiry alignment", () => {
  it("sessions last at least 30 minutes and end before the 35-minute hold", () => {
    for (const offset of [0, 1, 29_999, 30_000, 59_999]) {
      const now = NOW + offset;
      const exp = checkoutSessionExpiry(now, 30) * 1000;
      expect(exp - now).toBeGreaterThanOrEqual(30 * 60_000 + 30_000);
      expect(exp - now).toBeLessThanOrEqual(31.5 * 60_000);
      expect(exp % 60_000).toBe(0);
      expect(exp).toBeLessThan(NOW + HOLD_MS);
    }
  });

  it("creates the session with the aligned expiry and a per-booking idempotency key", async () => {
    const f = fakes(context());
    const r = await run(f);
    expect(r).toMatchObject({ ok: true, value: { sessionId: "cs_test_1", reused: false } });
    const [params, opts] = f.create.mock.calls[0]! as unknown as [Stripe.Checkout.SessionCreateParams, { idempotencyKey: string }];
    expect(params.expires_at).toBe(checkoutSessionExpiry(NOW, 30));
    expect(opts.idempotencyKey).toBe(`checkout:${BOOKING}:0:${params.expires_at}`);
    expect(f.rpc).toHaveBeenCalledWith("record_checkout_session", expect.objectContaining({
      target: BOOKING,
      renter: RENTER,
      p_amount_cents: amounts.totalCents,
      p_attempt: 0,
    }));
    expect(f.rpc).not.toHaveBeenCalledWith("auction_start_payment", expect.anything());
  });

  it("refuses a session that would outlive the hold", async () => {
    const f = fakes(context({}, { expiresAt: new Date(NOW + 30 * 60_000).toISOString() }));
    expect(await run(f)).toMatchObject({ ok: false, status: 409, body: { error: "hold_ending" } });
    expect(f.create).not.toHaveBeenCalled();
  });
});

describe("startCheckout", () => {
  it("reuses the open session while it has time left", async () => {
    const open = { id: "cs_open", url: "https://checkout.stripe.com/c/pay/cs_open", expiresAt: new Date(NOW + 20 * 60_000).toISOString() };
    const f = fakes(context({ openSession: open }));
    expect(await run(f)).toEqual({
      ok: true,
      value: { url: open.url, sessionId: "cs_open", expiresAt: open.expiresAt, reused: true },
    });
    expect(f.create).not.toHaveBeenCalled();
  });

  it("creates the Stripe customer once, keyed by user", async () => {
    const f = fakes(context({ customerId: null }));
    await run(f);
    expect(f.customers).toHaveBeenCalledWith(
      { email: "renter@example.com", metadata: { user_id: RENTER } },
      { idempotencyKey: `customer:${RENTER}` },
    );
    expect(f.rpc).toHaveBeenCalledWith("save_payment_customer", { renter: RENTER, customer_id: "cus_new" });
    expect((f.create.mock.calls[0]![0] as Stripe.Checkout.SessionCreateParams).customer).toBe("cus_new");
  });

  it("rejects paid, expired and cancelled bookings", async () => {
    expect(await run(fakes(context({}, { status: "confirmed" })))).toMatchObject({
      body: { error: "already_confirmed" },
    });
    for (const status of ["expired", "cancelled"] as const) {
      expect(await run(fakes(context({}, { status })))).toMatchObject({ body: { error: "hold_expired" } });
    }
  });

  it("expires and fails a session whose total differs from the snapshot", async () => {
    const f = fakes(context(), 1);
    await expect(run(f)).rejects.toThrow(/amount 1 != snapshot 14077/);
    expect(f.expire).toHaveBeenCalledWith("cs_test_1");
    expect(f.rpc).not.toHaveBeenCalledWith("record_checkout_session", expect.anything());
  });

  it("cards only: passes the card-only configuration and rejects sessions offering other methods", async () => {
    const ok = fakes(context());
    await startCheckout(ok.db, ok.stripe, RENTER, BOOKING, {
      siteUrl: "https://ybuy.test",
      nowMs: NOW,
      paymentMethodConfig: "pmc_cards",
    });
    expect(ok.create.mock.calls[0]![0]).toMatchObject({ payment_method_configuration: "pmc_cards" });

    const f = fakes(context(), undefined, ["card", "us_bank_account"]);
    await expect(run(f)).rejects.toThrow(/card-only/);
    expect(f.expire).toHaveBeenCalledWith("cs_test_1");
    expect(f.rpc).not.toHaveBeenCalledWith("record_checkout_session", expect.anything());
  });
});
