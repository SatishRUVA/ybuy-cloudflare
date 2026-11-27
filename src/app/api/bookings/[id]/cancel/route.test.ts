// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const readerRpc = vi.fn();
const adminRpc = vi.fn(async () => ({ data: { outcome: "created" }, error: null }));
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ auth: { getUser }, rpc: readerRpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc: adminRpc }) }));
const refundsCreate = vi.fn(async () => ({ id: "re_1", status: "succeeded" }));
vi.mock("@/lib/payments/stripe", () => ({
  getStripe: () => ({ refunds: { create: refundsCreate }, checkout: { sessions: { expire: vi.fn() } } }),
}));

import { GET as quote } from "../cancel-quote/route";
import { POST as ownerCancel } from "@/app/api/owner/bookings/[id]/cancel/route";
import { POST } from "./route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const ctx = { params: Promise.resolve({ id: BOOKING }) };
const post = (body?: unknown, handler = POST) =>
  handler(
    new Request(`http://x.test/api/bookings/${BOOKING}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    ctx,
  );

const QUOTE = {
  role: "renter",
  tier: "partial",
  pickupAt: "2027-03-10T09:00:00Z",
  hoursBefore: 30,
  nextTierAt: "2027-03-09T09:00:00Z",
  parts: { rental: 500, service_fee: 0, delivery: 0, installation: 0, protection: 100, tax: 42 },
  refundCents: 642,
  policy: { fullRefundHours: 48, partialRefundHours: 24, partialRentalRefundBps: 5000, ownerCancelLimit: 3, ownerCancelWindowDays: 90 },
};
const RESULT = {
  status: "cancelled",
  tier: "partial",
  refundCents: 642,
  ownerFeeCents: null,
  listingsPaused: false,
  refund: { refundId: "70000000-0000-4000-8000-0000000000f1", stripeKey: "refund:70000000-0000-4000-8000-0000000000f1", paymentIntentId: "pi_1", amountCents: 642 },
};

beforeEach(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
  getUser.mockResolvedValue({ data: { user: { id: "00000000-0000-4000-8000-00000000000b" } } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("cancel-quote returns the server's breakdown", async () => {
  readerRpc.mockResolvedValueOnce({ data: QUOTE, error: null });
  const res = await quote(new Request("http://x.test"), ctx);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ tier: "partial", refundCents: 642 });
  expect(readerRpc).toHaveBeenCalledWith("booking_cancel_quote", { target: BOOKING });
});

it("paid cancel: passes the expected tier, sends the refund with the row's key, hides the refund row", async () => {
  readerRpc.mockResolvedValueOnce({ data: RESULT, error: null });
  const res = await post({ expectedTier: "partial" });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({ status: "cancelled", tier: "partial", refundCents: 642 });
  expect(body.refund).toBeUndefined();
  expect(readerRpc).toHaveBeenCalledWith("booking_cancel_paid", {
    target: BOOKING,
    p_reason: null,
    p_expected_tier: "partial",
  });
  expect(refundsCreate).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: "pi_1", amount: 642 }), {
    idempotencyKey: RESULT.refund.stripeKey,
  });
});

it("tier_changed is a 409 with the new tier", async () => {
  readerRpc.mockResolvedValueOnce({ data: null, error: { message: "tier_changed", details: '{"tier":"late"}' } });
  const res = await post({ expectedTier: "partial" });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: "tier_changed", tier: "late" });
  expect(refundsCreate).not.toHaveBeenCalled();
});

it("non-parties get 404; auction bookings 409; signed out 401", async () => {
  readerRpc.mockResolvedValueOnce({ data: null, error: { message: "booking_not_found" } });
  expect((await post({ expectedTier: "full" })).status).toBe(404);
  readerRpc.mockResolvedValueOnce({ data: null, error: { message: "auction_not_cancellable" } });
  expect((await post({ expectedTier: "full" })).status).toBe(409);
  getUser.mockResolvedValueOnce({ data: { user: null } });
  expect((await post({ expectedTier: "full" })).status).toBe(401);
});

it("no body keeps the unpaid cancel path", async () => {
  readerRpc.mockResolvedValueOnce({ data: true, error: null });
  adminRpc.mockResolvedValueOnce({ data: { openSession: null }, error: null } as never);
  const res = await post();
  expect(res.status).toBe(200);
  expect(readerRpc).toHaveBeenCalledWith("cancel_booking", { target: BOOKING });
});

it("owner cancel requires a reason and sends tier owner", async () => {
  expect((await post({ expectedTier: "owner" }, ownerCancel)).status).toBe(400);
  readerRpc.mockResolvedValueOnce({ data: { ...RESULT, tier: "owner", ownerFeeCents: 67, refund: null }, error: null });
  const res = await post({ expectedTier: "owner", reason: "Tent is damaged" }, ownerCancel);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ tier: "owner", ownerFeeCents: 67 });
  expect(readerRpc).toHaveBeenCalledWith("booking_cancel_paid", {
    target: BOOKING,
    p_reason: "Tent is damaged",
    p_expected_tier: "owner",
  });
});
