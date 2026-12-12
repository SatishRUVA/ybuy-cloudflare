// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
const stripe = new Stripe("sk_test_unit", { httpClient: Stripe.createFetchHttpClient() });
const create = vi.spyOn(stripe.checkout.sessions, "create");
const expire = vi.spyOn(stripe.checkout.sessions, "expire");
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ rpc, auth: { getUser } }),
}));
vi.mock("@/lib/supabase/anon", () => ({
  getSupabaseAnonClient: () => ({
    from: () => ({ select: () => ({ maybeSingle: async () => ({
      data: { checkout_session_minutes: 30 }, error: null,
    }) }) }),
  }),
}));
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => stripe }));

import { POST } from "./route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const EXTENSION = "60000000-0000-4000-8000-000000000002";
const context = { params: Promise.resolve({ id: BOOKING }) };
const post = (body: unknown) => new Request("http://x.test", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "renter-1" } } });
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "pending_booking_extension") return {
      data: {
        id: EXTENSION,
        newEndDate: "2099-03-13",
        expiresAt: "2099-03-14T00:00:00.000Z",
        totalCents: 4300,
        chargeClass: "charge",
        approvalRequired: false,
        approved: false,
        checkoutSessionId: null,
        checkoutExpiresAt: null,
      },
      error: null,
    };
    return { data: { id: EXTENSION }, error: null };
  });
  create.mockResolvedValue({
    id: "cs_extension",
    url: "https://checkout.stripe.test/session",
    status: "open",
    payment_status: "unpaid",
    amount_total: 4300,
    payment_method_types: ["card"],
  } as Stripe.Response<Stripe.Checkout.Session>);
  expire.mockResolvedValue({
    id: "cs_extension",
    status: "expired",
    payment_status: "unpaid",
  } as Stripe.Response<Stripe.Checkout.Session>);
});
afterEach(() => vi.clearAllMocks());

it("requires a renter session and a valid extension ID", async () => {
  getUser.mockResolvedValueOnce({ data: { user: null } });
  expect((await POST(post({ extensionId: EXTENSION }), context)).status).toBe(401);
  expect((await POST(post({ extensionId: "bad" }), context)).status).toBe(422);
  expect(rpc).not.toHaveBeenCalled();
});

it("returns the Stripe URL after recording the session", async () => {
  const response = await POST(post({ extensionId: EXTENSION }), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ url: "https://checkout.stripe.test/session" });
  expect(rpc).toHaveBeenCalledWith("begin_extension_checkout", expect.objectContaining({
    p_extension: EXTENSION,
    p_session_id: "cs_extension",
  }));
});

it("maps an open Checkout attempt to user-facing copy", async () => {
  rpc.mockImplementation(async (fn: string) => fn === "pending_booking_extension"
    ? {
      data: {
        id: EXTENSION,
        newEndDate: "2099-03-13",
        expiresAt: "2099-03-14T00:00:00.000Z",
        totalCents: 4300,
        chargeClass: "charge",
        approvalRequired: false,
        approved: false,
        checkoutSessionId: null,
        checkoutExpiresAt: null,
      },
      error: null,
    }
    : { data: null, error: { message: "extension_payment_in_progress" } });
  const response = await POST(post({ extensionId: EXTENSION }), context);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: "extension_payment_in_progress",
    message: "Finish or close the payment page first.",
  });
});
