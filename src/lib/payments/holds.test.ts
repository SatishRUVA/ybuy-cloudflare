// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));

import { authorizationOf, holdStatusOf, placeHold, runHolds, type HoldClaim } from "./holds";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const HOLD = "70000000-0000-4000-8000-000000000001";
const claim: HoldClaim = {
  holdId: HOLD,
  bookingId: BOOKING,
  kind: "initial",
  amountCents: 5000,
  idempotencyKey: `hold:${BOOKING}:1`,
  customerId: "cus_1",
  checkoutPaymentIntentId: "pi_checkout",
};

function deps(over: { create?: unknown; createError?: unknown; rpc?: (fn: string) => unknown } = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const create = vi.fn(async () => {
    if (over.createError) throw over.createError;
    return over.create;
  });
  const cancel = vi.fn(async () => ({}));
  const stripe = {
    paymentIntents: {
      create,
      cancel,
      retrieve: vi.fn(async () => ({ payment_method: "pm_saved", client_secret: "secret" })),
    },
  } as unknown as Stripe;
  const db = {
    rpc: vi.fn(async (fn: string, args: Record<string, unknown> = {}) => {
      calls.push({ fn, args });
      return { data: over.rpc ? over.rpc(fn) : { outcome: "authorized" }, error: null };
    }),
  };
  return { d: { db, stripe }, calls, create, cancel };
}

describe("holdStatusOf", () => {
  it("maps Stripe statuses", () => {
    expect(holdStatusOf({ status: "requires_capture" })).toBe("authorized");
    expect(holdStatusOf({ status: "requires_action" })).toBe("requires_action");
    expect(holdStatusOf({ status: "requires_payment_method" })).toBe("requires_action");
    expect(holdStatusOf({ status: "canceled" })).toBe("failed");
  });
  it("reads capture_before and extended authorization from the charge", () => {
    const pi = {
      latest_charge: {
        payment_method_details: { card: { capture_before: 1_800_000_000, extended_authorization: { status: "enabled" } } },
      },
    } as unknown as Stripe.PaymentIntent;
    expect(authorizationOf(pi)).toEqual({ captureBefore: new Date(1_800_000_000_000).toISOString(), extended: true });
  });
});

describe("placeHold", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates a manual-capture off-session intent with the DB idempotency key", async () => {
    const { d, calls, create } = deps({ create: { id: "pi_hold", status: "requires_capture", latest_charge: null } });
    expect(await placeHold(d, claim)).toBe("authorized");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 5000,
        capture_method: "manual",
        off_session: true,
        confirm: true,
        payment_method: "pm_saved",
        payment_method_options: { card: { request_extended_authorization: "if_available" } },
      }),
      { idempotencyKey: claim.idempotencyKey },
    );
    expect(calls.at(-1)).toMatchObject({
      fn: "record_hold_result",
      args: { p_hold: HOLD, p_payment_intent: "pi_hold", p_status: "authorized" },
    });
  });

  it("records requires_action when the bank asks (card error carries the intent)", async () => {
    const err = Object.assign(new Error("authentication_required"), {
      raw: { payment_intent: { id: "pi_auth", status: "requires_action" } },
    });
    const { d, calls } = deps({ createError: err, rpc: () => ({ outcome: "requires_action" }) });
    expect(await placeHold(d, claim)).toBe("requires_action");
    expect(calls.at(-1)?.args).toMatchObject({ p_payment_intent: "pi_auth", p_status: "requires_action" });
  });

  it("fails without a saved card and never calls Stripe create", async () => {
    const { d, calls, create } = deps({ rpc: () => ({ outcome: "failed" }) });
    await placeHold(d, { ...claim, customerId: null });
    expect(create).not.toHaveBeenCalled();
    expect(calls.at(-1)?.args).toMatchObject({ p_status: "failed", p_error: "no_saved_card" });
  });

  it("cancels the intent the DB says is no longer needed", async () => {
    const { d, cancel } = deps({
      create: { id: "pi_late", status: "requires_capture" },
      rpc: () => ({ outcome: "release_required", cancelPaymentIntentId: "pi_late" }),
    });
    await placeHold(d, claim);
    expect(cancel).toHaveBeenCalledWith("pi_late", undefined, { idempotencyKey: "hold-cancel:pi_late" });
  });
});

describe("runHolds", () => {
  it("places, renews, releases and logs reminders", async () => {
    const { d, cancel } = deps({
      create: { id: "pi_x", status: "requires_capture" },
      rpc: (fn) =>
        ({
          hold_candidates: [claim],
          hold_renewal_candidates: [{ ...claim, kind: "renewal", idempotencyKey: `hold:${BOOKING}:2` }],
          hold_release_candidates: [{ holdId: HOLD, bookingId: BOOKING, paymentIntentId: "pi_old" }],
          hold_reminder_candidates: [{ bookingId: BOOKING, hours: 6 }],
        })[fn] ?? { outcome: "authorized" },
    });
    expect(await runHolds(d)).toEqual({ placed: 1, renewed: 1, released: 1, reminders: 1, errors: 0 });
    expect(cancel).toHaveBeenCalledWith("pi_old", undefined, { idempotencyKey: "hold-cancel:pi_old" });
  });
});
