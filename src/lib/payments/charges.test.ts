// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));

import { captureHold, chargeOffSession, offSessionStatusOf, runCharges, startBankConfirmation } from "./charges";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const HOLD = "70000000-0000-4000-8000-000000000001";
const CHARGE = "71000000-0000-4000-8000-000000000001";

const capture = {
  holdId: HOLD,
  bookingId: BOOKING,
  paymentIntentId: "pi_hold",
  amountCents: 700,
  idempotencyKey: `capture:${HOLD}`,
};
const offSession = {
  chargeId: CHARGE,
  bookingId: BOOKING,
  kind: "late_fee" as const,
  amountCents: 1200,
  idempotencyKey: `charge:${CHARGE}:2`,
  customerId: "cus_1",
  checkoutPaymentIntentId: "pi_checkout",
};
const charge = { id: "ch_1", balance_transaction: { fee: 51 }, payment_intent: "pi_x" };
const stripeError = (message: string, code: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { code, ...extra });

function deps(stripeOver: Record<string, unknown> = {}, rpcData: (fn: string) => unknown = () => ({ outcome: "ok" })) {
  const rpc = vi.fn(async (fn: string, _args?: Record<string, unknown>) => ({ data: rpcData(fn), error: null }));
  const stripe = {
    paymentIntents: {
      capture: vi.fn(async () => ({ id: "pi_hold", status: "succeeded", amount_received: 700, latest_charge: charge })),
      create: vi.fn(async () => ({ id: "pi_off", status: "succeeded", latest_charge: charge })),
      retrieve: vi.fn(async () => ({ payment_method: "pm_saved", status: "succeeded" })),
      confirm: vi.fn(),
      cancel: vi.fn(async () => ({ id: "pi_wait", status: "canceled" })),
      ...stripeOver,
    },
  } as unknown as Stripe;
  return { db: { rpc }, stripe, rpc };
}

describe("captureHold", () => {
  it("captures the server amount with the server key and records charge, fee and amount", async () => {
    const d = deps();
    await captureHold(d, capture);
    expect(d.stripe.paymentIntents.capture).toHaveBeenCalledWith(
      "pi_hold",
      { amount_to_capture: 700, expand: ["latest_charge.balance_transaction"] },
      { idempotencyKey: `capture:${HOLD}` },
    );
    expect(d.rpc).toHaveBeenCalledWith("record_hold_capture_result", {
      p_hold: HOLD,
      p_ok: true,
      p_charge_id: "ch_1",
      p_fee_cents: 51,
      p_amount_cents: 700,
      p_error: null,
    });
  });

  it("a decline is recorded as not ok with the error", async () => {
    const d = deps({ capture: vi.fn(async () => Promise.reject(stripeError("expired", "charge_expired_for_capture"))) });
    await captureHold(d, capture);
    expect(d.rpc.mock.calls[0]![1]).toMatchObject({ p_ok: false, p_error: "expired" });
  });

  it("already captured (lost response): reads the PaymentIntent and records success", async () => {
    const d = deps({
      capture: vi.fn(async () => Promise.reject(stripeError("state", "payment_intent_unexpected_state"))),
      retrieve: vi.fn(async () => ({ id: "pi_hold", status: "succeeded", amount_received: 700, latest_charge: charge })),
    });
    await captureHold(d, capture);
    expect(d.rpc.mock.calls[0]![1]).toMatchObject({ p_ok: true, p_charge_id: "ch_1" });
  });
});

describe("chargeOffSession", () => {
  it("charges the saved card off-session with the attempt key and metadata", async () => {
    const d = deps();
    await chargeOffSession(d, offSession);
    expect(d.stripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1200,
        customer: "cus_1",
        payment_method: "pm_saved",
        off_session: true,
        confirm: true,
        metadata: { booking_id: BOOKING, booking_charge_id: CHARGE, kind: "late_fee" },
      }),
      { idempotencyKey: `charge:${CHARGE}:2` },
    );
    expect(d.rpc.mock.calls[0]).toEqual([
      "record_offsession_result",
      {
        p_charge: CHARGE,
        p_status: "succeeded",
        p_payment_intent: "pi_off",
        p_charge_id: "ch_1",
        p_fee_cents: 51,
        p_error: null,
      },
    ]);
  });

  it("authentication_required -> requires_action; a decline -> failed; no saved card -> failed", async () => {
    const authErr = stripeError("auth", "authentication_required", {
      raw: { payment_intent: { id: "pi_auth", status: "requires_payment_method" } },
    });
    const d1 = deps({ create: vi.fn(async () => Promise.reject(authErr)) });
    await chargeOffSession(d1, offSession);
    expect(d1.rpc.mock.calls[0]![1]).toMatchObject({ p_status: "requires_action", p_payment_intent: "pi_auth" });

    const d2 = deps({ create: vi.fn(async () => Promise.reject(stripeError("declined", "card_declined"))) });
    await chargeOffSession(d2, offSession);
    expect(d2.rpc.mock.calls[0]![1]).toMatchObject({ p_status: "failed", p_error: "declined" });

    const d3 = deps();
    await chargeOffSession(d3, { ...offSession, customerId: null });
    expect(d3.stripe.paymentIntents.create).not.toHaveBeenCalled();
    expect(d3.rpc.mock.calls[0]![1]).toMatchObject({ p_status: "failed", p_error: "no_saved_card" });
  });

  it("maps PaymentIntent statuses", () => {
    expect(offSessionStatusOf({ status: "succeeded" })).toBe("succeeded");
    expect(offSessionStatusOf({ status: "requires_action" })).toBe("requires_action");
    expect(offSessionStatusOf(null, "authentication_required")).toBe("requires_action");
    expect(offSessionStatusOf({ status: "requires_payment_method" })).toBe("failed");
  });
});

it("runCharges expires claims and bank waits, captures, then charges", async () => {
  const d = deps({}, (fn) =>
    fn === "expire_damage_claims"
      ? 2
      : fn === "expire_fee_actions"
        ? [{ chargeId: CHARGE, bookingId: BOOKING, paymentIntentId: "pi_wait" }, { chargeId: HOLD, bookingId: BOOKING, paymentIntentId: null }]
      : fn === "claim_hold_captures"
        ? [capture]
        : fn === "claim_offsession_charges"
          ? [offSession]
          : { outcome: fn === "record_hold_capture_result" ? "captured" : "succeeded" },
  );
  expect(await runCharges(d)).toEqual({ claimsExpired: 2, captured: 1, charged: 1, needsAction: 0, movedToBalance: 2, errors: 0 });
  // The expired bank wait's PaymentIntent is cancelled once (stable key) so it can't charge later.
  expect(d.stripe.paymentIntents.cancel).toHaveBeenCalledTimes(1);
  expect(d.stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_wait", undefined, { idempotencyKey: `fee-cancel:${CHARGE}` });
  expect(d.rpc.mock.calls.map((c) => c[0])).toEqual([
    "expire_damage_claims",
    "expire_fee_actions",
    "claim_hold_captures",
    "record_hold_capture_result",
    "claim_offsession_charges",
    "record_offsession_result",
  ]);
});

it("startBankConfirmation confirms with the return URL and returns Stripe's redirect", async () => {
  const d = deps({
    retrieve: vi.fn(async () => ({
      status: "requires_payment_method",
      payment_method: null,
      last_payment_error: { payment_method: { id: "pm_9" } },
    })),
    confirm: vi.fn(async () => ({
      status: "requires_action",
      next_action: { redirect_to_url: { url: "https://hooks.stripe.com/3ds" } },
    })),
  });
  expect(await startBankConfirmation(d.stripe, "pi_auth", "https://site/back")).toEqual({
    done: false,
    redirectUrl: "https://hooks.stripe.com/3ds",
  });
  expect(d.stripe.paymentIntents.confirm).toHaveBeenCalledWith("pi_auth", {
    return_url: "https://site/back",
    use_stripe_sdk: false,
    payment_method: "pm_9",
  });
});
