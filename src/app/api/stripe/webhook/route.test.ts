// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/payments/stripe", async () => {
  const S = (await import("stripe")).default;
  const client = new S("sk_test_unit", { httpClient: S.createFetchHttpClient() });
  return { getStripe: () => client, stripeCrypto: S.createSubtleCryptoProvider() };
});

import { getStripe } from "@/lib/payments/stripe";
import { POST } from "./route";

const stripe = getStripe()!;
const refundsCreate = vi.spyOn(stripe.refunds, "create");

const SECRET = "whsec_unit_test";
const BOOKING = "60000000-0000-4000-8000-000000000001";

function checkoutEvent(id: string, type: string, o: Record<string, unknown> = {}) {
  return {
    id,
    object: "event",
    type,
    created: 1_800_000_000,
    data: {
      object: {
        id: "cs_test_1",
        object: "checkout.session",
        amount_total: 1916,
        payment_intent: "pi_1",
        payment_status: type === "checkout.session.expired" ? "unpaid" : "paid",
        status: type === "checkout.session.expired" ? "expired" : "complete",
        metadata: { booking_id: BOOKING },
        client_reference_id: BOOKING,
        ...o,
      },
    },
  };
}

async function deliver(event: object, secret = SECRET) {
  const payload = JSON.stringify(event);
  const header = await stripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  const res = await POST(
    new Request("http://x.test/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": header, "content-type": "application/json" },
      body: payload,
    }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const outcome = (o: Record<string, unknown>) => {
  rpc.mockImplementation(async (fn: string) =>
    fn === "apply_stripe_event" ? { data: o, error: null } : { data: [], error: null },
  );
};

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("RESEND_API_KEY", "");
  rpc.mockReset();
  refundsCreate.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/stripe/webhook", () => {
  it("valid completed event: applied with the session's amount, payment intent and booking", async () => {
    outcome({ outcome: "confirmed", bookingId: BOOKING });
    const res = await deliver(checkoutEvent("evt_1", "checkout.session.completed"));
    expect(res).toEqual({ status: 200, json: { received: true, outcome: "confirmed" } });
    expect(rpc).toHaveBeenCalledWith("apply_stripe_event", {
      p_event_id: "evt_1",
      p_type: "checkout.session.completed",
      p_created: new Date(1_800_000_000_000).toISOString(),
      p_session_id: "cs_test_1",
      p_booking: BOOKING,
      p_payment_intent: "pi_1",
      p_amount_cents: 1916,
      p_payment_status: "paid",
    });
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("bad signature: 400 and nothing applied", async () => {
    const res = await deliver(checkoutEvent("evt_1", "checkout.session.completed"), "whsec_wrong");
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    const missing = await POST(new Request("http://x.test", { method: "POST", body: "{}" }));
    expect(missing.status).toBe(400);
  });

  it("duplicate delivery: 200 with no side effects", async () => {
    outcome({ outcome: "duplicate" });
    const res = await deliver(checkoutEvent("evt_1", "checkout.session.completed"));
    expect(res.json.outcome).toBe("duplicate");
    expect(refundsCreate).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("out of order: an expiry after confirmation is acknowledged and ignored", async () => {
    outcome({ outcome: "ignored", bookingId: BOOKING });
    const res = await deliver(checkoutEvent("evt_2", "checkout.session.expired", { payment_intent: null }));
    expect(res).toEqual({ status: 200, json: { received: true, outcome: "ignored" } });
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_type: "checkout.session.expired", p_payment_intent: null });
  });

  it("expired session releases the dates", async () => {
    outcome({ outcome: "released", bookingId: BOOKING });
    const res = await deliver(checkoutEvent("evt_3", "checkout.session.expired", { payment_intent: null }));
    expect(res.json.outcome).toBe("released");
  });

  it("late payment after expiry: refunds idempotently and emails the renter", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchMock = vi.fn(async () => Response.json({ id: "msg_1" }));
    vi.stubGlobal("fetch", fetchMock);
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "apply_stripe_event")
        return {
          data: { outcome: "refund_required", bookingId: BOOKING, paymentIntentId: "pi_1", amountCents: 1916, refundId: "70000000-0000-4000-8000-0000000000f1" },
          error: null,
        };
      if (fn === "claim_notification_emails")
        return {
          data: [
            {
              id: "70000000-0000-4000-8000-000000000001",
              kind: "payment_refunded",
              recipientRole: "renter",
              to: "renter@example.com",
              firstName: "Rae",
              bookingId: BOOKING,
              listingTitle: "Cordless drill",
              startDate: "2027-03-10",
              endDate: "2027-03-11",
              quantity: 1,
              handoff: "pickup",
              totalCents: 1916,
              ownerShareCents: 1500,
              refundCents: 1916,
            },
          ],
          error: null,
        };
      return { data: null, error: null };
    });
    refundsCreate.mockResolvedValue({ id: "re_1", status: "succeeded" } as Stripe.Response<Stripe.Refund>);

    const res = await deliver(checkoutEvent("evt_late", "checkout.session.completed"));
    expect(res.json.outcome).toBe("refund_required");
    expect(refundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: "pi_1", metadata: expect.objectContaining({ booking_id: BOOKING }) }),
      { idempotencyKey: "refund:70000000-0000-4000-8000-0000000000f1" },
    );
    expect(rpc).toHaveBeenCalledWith("record_refund_result_by_id", {
      p_refund: "70000000-0000-4000-8000-0000000000f1",
      p_refund_id: "re_1",
      p_ok: true,
      p_error: null,
    });
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>)["idempotency-key"]).toBe(
      "email-70000000-0000-4000-8000-000000000001",
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      to: ["renter@example.com"],
      subject: "Refund for Cordless drill · 60000000",
    });
    expect(rpc).toHaveBeenCalledWith("mark_notification_email", expect.objectContaining({ p_sent: true }));
  });

  it("a failed refund is recorded for reconciliation and the event still succeeds", async () => {
    outcome({ outcome: "refund_required", bookingId: BOOKING, paymentIntentId: "pi_1", amountCents: 1916, refundId: "70000000-0000-4000-8000-0000000000f1" });
    refundsCreate.mockRejectedValue(new Error("stripe down"));
    const res = await deliver(checkoutEvent("evt_4", "checkout.session.completed"));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("record_refund_result_by_id", expect.objectContaining({ p_ok: false, p_error: "stripe down" }));
  });

  it("database failure returns 500 so Stripe retries", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "connection reset" } });
    const res = await deliver(checkoutEvent("evt_5", "checkout.session.completed"));
    expect(res.status).toBe(500);
  });

  it("other event types are acknowledged without touching the database", async () => {
    const res = await deliver({ id: "evt_6", object: "event", type: "customer.created", created: 1, data: { object: {} } });
    expect(res.json.outcome).toBe("ignored");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/stripe/webhook: deposit holds (Phase 8a)", () => {
  const holdEvent = (id: string, type: string, o: Record<string, unknown> = {}) => ({
    id,
    object: "event",
    type,
    created: 1_800_000_000,
    data: {
      object: {
        id: "pi_hold",
        object: "payment_intent",
        amount_capturable: 5000,
        status: "requires_capture",
        metadata: { booking_id: BOOKING, hold_id: "h" },
        ...o,
      },
    },
  });

  it("amount_capturable_updated reaches apply_stripe_event with the hold intent", async () => {
    outcome({ outcome: "authorized", bookingId: BOOKING });
    const res = await deliver(holdEvent("evt_h1", "payment_intent.amount_capturable_updated"));
    expect(res).toEqual({ status: 200, json: { received: true, outcome: "authorized" } });
    expect(rpc).toHaveBeenCalledWith("apply_stripe_event", {
      p_event_id: "evt_h1",
      p_type: "payment_intent.amount_capturable_updated",
      p_created: new Date(1_800_000_000_000).toISOString(),
      p_session_id: null,
      p_booking: BOOKING,
      p_payment_intent: "pi_hold",
      p_amount_cents: 5000,
      p_payment_status: "requires_capture",
      p_capture_before: null,
    });
  });

  it("cancels an intent the database no longer needs", async () => {
    const cancel = vi.spyOn(stripe.paymentIntents, "cancel").mockResolvedValue({} as never);
    outcome({ outcome: "release_required", bookingId: BOOKING, cancelPaymentIntentId: "pi_hold" });
    const res = await deliver(holdEvent("evt_h2", "payment_intent.amount_capturable_updated"));
    expect(res.json.outcome).toBe("release_required");
    expect(cancel).toHaveBeenCalledWith("pi_hold", undefined, { idempotencyKey: "hold-cancel:pi_hold" });
  });

  it("requires_action, payment_failed and canceled are applied; other intent events are ignored", async () => {
    outcome({ outcome: "hold_lost", bookingId: BOOKING });
    for (const type of ["payment_intent.requires_action", "payment_intent.payment_failed", "payment_intent.canceled"]) {
      await deliver(holdEvent(`evt_${type}`, type));
    }
    expect(rpc.mock.calls.filter((c) => c[0] === "apply_stripe_event")).toHaveLength(3);
    rpc.mockClear();
    const res = await deliver(holdEvent("evt_h9", "payment_intent.created"));
    expect(res.json.outcome).toBe("ignored");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/stripe/webhook: money events (Phase 9a)", () => {
  const ev = (id: string, type: string, object: Record<string, unknown>) => ({
    id,
    object: "event",
    type,
    created: 1_800_000_000,
    data: { object },
  });
  const money = (o: Record<string, unknown>) =>
    rpc.mockImplementation(async (fn: string) =>
      fn === "apply_stripe_money_event" ? { data: o, error: null } : { data: null, error: null },
    );
  const btRetrieve = vi.spyOn(stripe.balanceTransactions, "retrieve");

  it("transfer.reversed passes the transfer, reversal amount and metadata", async () => {
    money({ outcome: "applied", bookingId: BOOKING });
    const res = await deliver(
      ev("evt_tr", "transfer.reversed", {
        id: "tr_1",
        object: "transfer",
        amount: 1000,
        amount_reversed: 400,
        metadata: { owner_transfer_id: "x" },
      }),
    );
    expect(res.json).toEqual({ received: true, outcome: "applied" });
    expect(rpc).toHaveBeenCalledWith("apply_stripe_money_event", {
      p_event_id: "evt_tr",
      p_type: "transfer.reversed",
      p_created: new Date(1_800_000_000_000).toISOString(),
      p_object: { id: "tr_1", amount: 1000, amount_reversed: 400, metadata: { owner_transfer_id: "x" } },
    });
  });

  it("payment_intent.succeeded (a confirmed fee charge or a capture) passes the intent, its charge and metadata", async () => {
    money({ outcome: "succeeded", bookingId: BOOKING });
    const res = await deliver(
      ev("evt_pi_ok", "payment_intent.succeeded", {
        id: "pi_fee",
        object: "payment_intent",
        latest_charge: "ch_fee",
        amount_received: 1200,
        metadata: { booking_id: BOOKING, booking_charge_id: "c1" },
      }),
    );
    expect(res.json).toEqual({ received: true, outcome: "succeeded" });
    expect(rpc).toHaveBeenCalledWith(
      "apply_stripe_money_event",
      expect.objectContaining({
        p_type: "payment_intent.succeeded",
        p_object: {
          id: "pi_fee",
          latest_charge: "ch_fee",
          amount_received: 1200,
          card_last4: null,
          metadata: { booking_id: BOOKING, booking_charge_id: "c1" },
        },
      }),
    );
  });

  it("charge.captured (hold capture) carries the fee like charge.updated", async () => {
    money({ outcome: "recorded", bookingId: BOOKING });
    btRetrieve.mockResolvedValue({ id: "txn_2", fee: 45 } as Stripe.Response<Stripe.BalanceTransaction>);
    await deliver(
      ev("evt_cap", "charge.captured", {
        id: "ch_cap",
        object: "charge",
        amount: 5000,
        amount_refunded: 0,
        payment_intent: "pi_hold",
        balance_transaction: "txn_2",
      }),
    );
    expect(rpc).toHaveBeenCalledWith(
      "apply_stripe_money_event",
      expect.objectContaining({
        p_type: "charge.captured",
        p_object: { id: "ch_cap", payment_intent: "pi_hold", amount: 5000, amount_refunded: 0, card_last4: null, fee_cents: 45 },
      }),
    );
  });

  it("charge.updated reads the fee from the balance transaction", async () => {
    money({ outcome: "recorded", bookingId: BOOKING });
    btRetrieve.mockResolvedValue({ id: "txn_1", fee: 86 } as Stripe.Response<Stripe.BalanceTransaction>);
    await deliver(
      ev("evt_ch", "charge.updated", {
        id: "ch_1",
        object: "charge",
        amount: 1916,
        amount_refunded: 0,
        payment_intent: "pi_1",
        balance_transaction: "txn_1",
      }),
    );
    expect(btRetrieve).toHaveBeenCalledWith("txn_1");
    expect(rpc).toHaveBeenCalledWith(
      "apply_stripe_money_event",
      expect.objectContaining({
        p_object: { id: "ch_1", payment_intent: "pi_1", amount: 1916, amount_refunded: 0, card_last4: null, fee_cents: 86 },
      }),
    );
  });

  it("a Dashboard refund (no metadata) reaches the database for recording and flagging", async () => {
    money({ outcome: "recorded_unknown", bookingId: BOOKING });
    const res = await deliver(
      ev("evt_rf", "refund.created", {
        id: "re_dash",
        object: "refund",
        amount: 250,
        status: "succeeded",
        payment_intent: "pi_1",
        charge: "ch_1",
        metadata: {},
      }),
    );
    expect(res.json.outcome).toBe("recorded_unknown");
    expect(rpc).toHaveBeenCalledWith(
      "apply_stripe_money_event",
      expect.objectContaining({
        p_type: "refund.created",
        p_object: { id: "re_dash", amount: 250, status: "succeeded", payment_intent: "pi_1", charge: "ch_1", metadata: {} },
      }),
    );
  });

  it("refund.failed and a database error return 500 so Stripe retries", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    const res = await deliver(
      ev("evt_rf2", "refund.failed", { id: "re_1", object: "refund", amount: 1, status: "failed", metadata: {} }),
    );
    expect(res.status).toBe(500);
  });
});

describe("POST /api/stripe/webhook: balances and chargebacks (Phase 9d)", () => {
  const ev = (id: string, type: string, object: Record<string, unknown>) => ({
    id,
    object: "event",
    type,
    created: 1_800_000_000,
    data: { object },
  });
  const money = (o: Record<string, unknown>) =>
    rpc.mockImplementation(async (fn: string) =>
      fn === "apply_stripe_money_event" ? { data: o, error: null } : { data: null, error: null },
    );
  const piRetrieve = vi.spyOn(stripe.paymentIntents, "retrieve");
  const BAL = "80000000-0000-4000-8000-000000000001";

  it("a balance checkout goes to the money events with its charge and fee, not to booking confirmation", async () => {
    money({ outcome: "balance_paid", bookingId: BOOKING });
    piRetrieve.mockResolvedValue({
      id: "pi_bal",
      latest_charge: { id: "ch_bal", balance_transaction: { id: "txn_b", fee: 175 } },
    } as unknown as Stripe.Response<Stripe.PaymentIntent>);
    const res = await deliver(
      checkoutEvent("evt_bal", "checkout.session.completed", {
        id: "cs_bal",
        amount_total: 5000,
        payment_intent: "pi_bal",
        metadata: { kind: "balance", balance_id: BAL, booking_id: BOOKING },
        client_reference_id: BAL,
      }),
    );
    expect(res.json).toEqual({ received: true, outcome: "balance_paid" });
    expect(rpc).not.toHaveBeenCalledWith("apply_stripe_event", expect.anything());
    expect(rpc).toHaveBeenCalledWith("apply_stripe_money_event", {
      p_event_id: "evt_bal",
      p_type: "checkout.session.completed",
      p_created: new Date(1_800_000_000_000).toISOString(),
      p_object: {
        id: "cs_bal",
        metadata: { kind: "balance", balance_id: BAL, booking_id: BOOKING },
        payment_intent: "pi_bal",
        amount_total: 5000,
        payment_status: "paid",
        charge_id: "ch_bal",
        fee_cents: 175,
        card_last4: null,
      },
    });
  });

  describe("POST /api/stripe/webhook: extension Checkout", () => {
    const EXTENSION = "60000000-0000-4000-8000-000000000002";
    const piRetrieve = vi.spyOn(stripe.paymentIntents, "retrieve");
    const extensionEvent = (id: string) => checkoutEvent(id, "checkout.session.completed", {
      id: `cs_${id}`,
      amount_total: 4300,
      payment_intent: "pi_extension",
      metadata: { kind: "extension", extension_id: EXTENSION, booking_id: BOOKING },
      client_reference_id: EXTENSION,
    });

    beforeEach(() => {
      vi.stubEnv("RESEND_API_KEY", "");
      piRetrieve.mockResolvedValue({
        id: "pi_extension",
        latest_charge: { id: "ch_extension", balance_transaction: { id: "txn_extension", fee: 125 } },
      } as unknown as Stripe.Response<Stripe.PaymentIntent>);
    });

    it("applies a paid extension using the Checkout money object", async () => {
      rpc.mockImplementation(async (fn: string) => fn === "apply_extension_payment"
        ? { data: { outcome: "confirmed", bookingId: BOOKING }, error: null }
        : { data: null, error: null });
      const res = await deliver(extensionEvent("evt_extension_paid"));
      expect(res.json).toEqual({ received: true, outcome: "confirmed" });
      expect(rpc).toHaveBeenCalledWith("apply_extension_payment", {
        o: {
          id: "cs_evt_extension_paid",
          metadata: { kind: "extension", extension_id: EXTENSION, booking_id: BOOKING },
          payment_intent: "pi_extension",
          amount_total: 4300,
          payment_status: "paid",
          charge_id: "ch_extension",
          fee_cents: 125,
          card_last4: null,
        },
        p_actor: "webhook",
      });
      expect(rpc).not.toHaveBeenCalledWith("apply_stripe_event", expect.anything());
      expect(rpc).not.toHaveBeenCalledWith("apply_stripe_money_event", expect.anything());
    });

    it("treats a duplicate paid extension as already applied", async () => {
      rpc.mockImplementation(async (fn: string) => fn === "apply_extension_payment"
        ? { data: { outcome: "already_applied", bookingId: BOOKING }, error: null }
        : { data: null, error: null });
      const res = await deliver(extensionEvent("evt_extension_duplicate"));
      expect(res.json).toEqual({ received: true, outcome: "already_applied" });
      expect(refundsCreate).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledTimes(1);
    });

    it("refunds a paid extension that arrived after its hold closed", async () => {
      const refundId = "70000000-0000-4000-8000-0000000000f2";
      rpc.mockImplementation(async (fn: string) => {
        if (fn === "apply_extension_payment") {
          return {
            data: {
              outcome: "refund_required",
              bookingId: BOOKING,
              paymentIntentId: "pi_extension",
              amountCents: 4300,
              refundId,
              refundStripeKey: "extension_refund:60000000-0000-4000-8000-000000000002",
            },
            error: null,
          };
        }
        return { data: null, error: null };
      });
      refundsCreate.mockResolvedValue({
        id: "re_extension",
        status: "succeeded",
      } as Stripe.Response<Stripe.Refund>);
      const res = await deliver(extensionEvent("evt_extension_late"));
      expect(res.json).toEqual({ received: true, outcome: "refund_required" });
      expect(refundsCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_intent: "pi_extension",
          amount: 4300,
          metadata: { booking_id: BOOKING, payment_refund_id: refundId },
        }),
        { idempotencyKey: "extension_refund:60000000-0000-4000-8000-000000000002" },
      );
      expect(rpc).toHaveBeenCalledWith("record_refund_result_by_id", {
        p_refund: refundId,
        p_refund_id: "re_extension",
        p_ok: true,
        p_error: null,
      });
    });
  });

  it("refunds a duplicate balance payment through the shared idempotent refund path", async () => {
    const refundId = "70000000-0000-4000-8000-0000000000f1";
    money({
      outcome: "refunded_duplicate",
      bookingId: BOOKING,
      paymentIntentId: "pi_dup",
      amountCents: 5000,
      refundId,
      refundStripeKey: "balance_dup_refund:pi_dup",
    });
    refundsCreate.mockResolvedValue({
      id: "re_dup",
      status: "succeeded",
    } as Stripe.Response<Stripe.Refund>);
    const res = await deliver(
      checkoutEvent("evt_bal_dup", "checkout.session.completed", {
        id: "cs_bal_dup",
        amount_total: 5000,
        payment_intent: "pi_dup",
        metadata: { kind: "balance", balance_id: BAL, booking_id: BOOKING },
        client_reference_id: BAL,
      }),
    );
    expect(res.json).toEqual({ received: true, outcome: "refunded_duplicate" });
    expect(refundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_intent: "pi_dup",
        amount: 5000,
        metadata: { booking_id: BOOKING, payment_refund_id: refundId },
      }),
      { idempotencyKey: "balance_dup_refund:pi_dup" },
    );
    expect(rpc).toHaveBeenCalledWith("record_refund_result_by_id", {
      p_refund: refundId,
      p_refund_id: "re_dup",
      p_ok: true,
      p_error: null,
    });
  });

  it("dispute events pass the charge, status, deadline and cumulative funds", async () => {
    money({ outcome: "dispute_open", bookingId: null });
    const res = await deliver(
      ev("evt_dp", "charge.dispute.funds_withdrawn", {
        id: "dp_1",
        object: "dispute",
        amount: 1500,
        charge: "ch_1",
        payment_intent: "pi_1",
        reason: "fraudulent",
        status: "needs_response",
        evidence_details: { due_by: 1_800_100_000 },
        balance_transactions: [{ net: -3000 }, { net: 200 }],
      }),
    );
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "apply_stripe_money_event",
      expect.objectContaining({
        p_type: "charge.dispute.funds_withdrawn",
        p_object: {
          id: "dp_1",
          charge: "ch_1",
          payment_intent: "pi_1",
          amount: 1500,
          reason: "fraudulent",
          status: "needs_response",
          evidence_due_by: new Date(1_800_100_000_000).toISOString(),
          withdrawn_cents: 3000,
          reinstated_cents: 200,
        },
      }),
    );
  });
});
