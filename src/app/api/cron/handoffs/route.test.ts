// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc }) }));
const refundsCreate = vi.fn(async () => ({ id: "re_1", status: "succeeded" }));
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => ({ refunds: { create: refundsCreate } }) }));

import { POST } from "./route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const call = (auth = "Bearer cron_secret_value") =>
  POST(new Request("http://x.test/api/cron/handoffs", { method: "POST", headers: { authorization: auth } }));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron_secret_value");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "payment_reconcile_candidates") {
      return {
        data: {
          pending: [],
          stale: [],
          refunds: [{ refundId: "70000000-0000-4000-8000-0000000000f1", idempotencyKey: `refund:${BOOKING}:renter_no_show`, paymentIntentId: "pi_pay", bookingId: BOOKING, amountCents: 100 }],
        },
        error: null,
      };
    }
    if (fn === "advance_booking_states") return { data: { holdMissed: 1 }, error: null };
    return { data: 0, error: null };
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("rejects a wrong secret", async () => {
  expect((await call("Bearer nope")).status).toBe(401);
});

it("advances states, expires reschedules, assigns windows, then sends partial refunds", async () => {
  const res = await call();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ states: { holdMissed: 1 }, refunds: 1 });
  expect(rpc.mock.calls.map((c) => c[0]).slice(0, 5)).toEqual([
    "advance_booking_states",
    "advance_unresolved_handoffs",
    "expire_reschedules",
    "autoassign_windows",
    "payment_reconcile_candidates",
  ]);
  expect(refundsCreate).toHaveBeenCalledWith(
    expect.objectContaining({ payment_intent: "pi_pay", amount: 100 }),
    { idempotencyKey: "refund:70000000-0000-4000-8000-0000000000f1" },
  );
});

it("sends a pre-9a refund row with its original key (refund:<payment intent>)", async () => {
  rpc.mockImplementation(async (fn: string) =>
    fn === "payment_reconcile_candidates"
      ? {
          data: {
            pending: [],
            stale: [],
            refunds: [{ refundId: "70000000-0000-4000-8000-0000000000f2", idempotencyKey: `refund:${BOOKING}:owner_no_show`, stripeKey: "refund:pi_old", paymentIntentId: "pi_old", bookingId: BOOKING, amountCents: 100 }],
          },
          error: null,
        }
      : { data: 0, error: null },
  );
  expect((await call()).status).toBe(200);
  expect(refundsCreate).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: "pi_old" }), {
    idempotencyKey: "refund:pi_old",
  });
});

it("500 when a step fails", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
  expect((await call()).status).toBe(500);
});
