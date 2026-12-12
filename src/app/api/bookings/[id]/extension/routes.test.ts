// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
const adminLookup = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ rpc, auth: { getUser } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: adminLookup }) }) }) }),
  }),
}));

import { GET as quote } from "./quote/route";
import { GET as pendingExtension } from "./route";
import { POST as requestExtension } from "./route";
import { POST as respond } from "./respond/route";

const ID = "60000000-0000-4000-8000-000000000001";
const EXTENSION = "60000000-0000-4000-8000-000000000002";
const context = { params: Promise.resolve({ id: ID }) };
const post = (body: unknown) => new Request("http://x.test", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  rpc.mockResolvedValue({ data: { status: "confirmed" }, error: null });
});
afterEach(() => vi.clearAllMocks());

it("validates the quote date and requires a session", async () => {
  expect((await quote(new Request("http://x.test?end=bad"), context)).status).toBe(422);
  expect(rpc).not.toHaveBeenCalled();
  getUser.mockResolvedValueOnce({ data: { user: null } });
  expect((await quote(new Request("http://x.test?end=2099-01-02"), context)).status).toBe(401);
});

it("reports whether the owner approved a pending charged extension", async () => {
  rpc.mockResolvedValueOnce({
    data: {
      id: EXTENSION,
      newEndDate: "2099-01-03",
      expiresAt: "2099-01-03T12:00:00.000Z",
      totalCents: 100,
      chargeClass: "charge",
      approvalRequired: true,
    },
    error: null,
  });
  adminLookup.mockResolvedValueOnce({ data: { approved_at: "2099-01-02T12:00:00.000Z" }, error: null });
  const response = await pendingExtension(new Request("http://x.test"), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id: EXTENSION, approvalRequired: true, approved: true });
});

it("submits exactly one return window and the displayed price for server revalidation", async () => {
  const body = { newEndDate: "2099-01-02", pickupSlot: "2099-01-02T10:00:00Z",
    deliverySlotId: null, expectedTotalCents: 0 };
  expect((await requestExtension(post(body), context)).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("submit_booking_extension", {
    p_booking: ID, p_new_end: body.newEndDate, p_pickup_slot: body.pickupSlot,
    p_delivery_slot: null, p_expected_total: 0,
  });
  expect((await requestExtension(post({ ...body, deliverySlotId: EXTENSION }), context)).status).toBe(422);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("scopes owner decisions to the booking and accepts a paid extension request", async () => {
  await respond(post({ extensionId: EXTENSION, approve: false }), context);
  expect(rpc).toHaveBeenCalledWith("respond_booking_extension", {
    p_booking: ID, p_extension: EXTENSION, p_approve: false,
  });
  rpc.mockResolvedValueOnce({
    data: { id: EXTENSION, status: "pending", expiresAt: "2099-01-03T00:00:00.000Z" },
    error: null,
  });
  const response = await requestExtension(post({ newEndDate: "2099-01-02", pickupSlot: "2099-01-02T10:00:00Z",
    deliverySlotId: null, expectedTotalCents: 100 }), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id: EXTENSION, status: "pending" });
});
