// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const userRpc = vi.fn();
const adminRpc = vi.fn();
const getUser = vi.fn();
const sessionsCreate = vi.fn();
const sessionsExpire = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: async () => ({ rpc: userRpc, auth: { getUser } }) }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc: adminRpc }) }));
vi.mock("@/lib/payments/stripe", () => ({
  getStripe: () => ({ checkout: { sessions: { create: sessionsCreate, expire: sessionsExpire } } }),
}));

import { GET } from "./route";
import { POST as checkout } from "./[id]/checkout/route";
import { POST as offset } from "./[id]/offset/route";

const BAL = "80000000-0000-4000-8000-000000000001";
const BOOKING = "60000000-0000-4000-8000-000000000001";
const ctx = (id = BAL) => ({ params: Promise.resolve({ id }) });
const post = () => new Request("http://x.test/api/payments/balances/x", { method: "POST" });
const start = {
  balanceId: BAL,
  bookingId: BOOKING,
  kind: "late_fee",
  amountCents: 5000,
  idempotencyKey: `balance:${BAL}:2`,
  expiresMinutes: 60,
  listingTitle: "Party tent",
  customerId: "cus_1",
};

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("GET /api/payments/balances", () => {
  it("401 signed out", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await GET()).status).toBe(401);
  });

  it("returns the server's balances", async () => {
    const data = {
      totalCents: 5000,
      offsetAvailableCents: 0,
      items: [{ id: BAL, bookingId: BOOKING, listingTitle: "Party tent", kind: "late_fee", amountCents: 5000, remainingCents: 5000, createdAt: "2026-11-27T00:00:00Z", canOffset: false }],
    };
    userRpc.mockResolvedValue({ data, error: null });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(data);
    expect(userRpc).toHaveBeenCalledWith("my_balances", {});
  });
});

describe("POST /api/payments/balances/:id/checkout", () => {
  it("404 for a bad id, 401 signed out", async () => {
    expect((await checkout(post(), ctx("nope"))).status).toBe(404);
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await checkout(post(), ctx())).status).toBe(401);
  });

  it("opens a card-only session for the server amount with the server key", async () => {
    adminRpc.mockImplementation(async (fn: string) => ({ data: fn === "balance_checkout_start" ? start : null, error: null }));
    sessionsCreate.mockResolvedValue({ id: "cs_1", url: "https://checkout/cs_1", amount_total: 5000, payment_method_types: ["card"] });
    const res = await checkout(post(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://checkout/cs_1" });
    const [params, opts] = sessionsCreate.mock.calls[0]!;
    expect(opts).toEqual({ idempotencyKey: `balance:${BAL}:2` });
    expect(params).toMatchObject({
      customer: "cus_1",
      metadata: { kind: "balance", balance_id: BAL, booking_id: BOOKING },
      line_items: [{ price_data: { unit_amount: 5000 } }],
      payment_intent_data: { transfer_group: `booking_${BOOKING}` },
    });
    expect(adminRpc).toHaveBeenCalledWith("balance_checkout_start", { p_balance: BAL, p_renter: "u1" });
    expect(adminRpc).toHaveBeenCalledWith("balance_checkout_opened", { p_balance: BAL, p_session: "cs_1" });
  });

  it("fails closed when the session offers more than cards", async () => {
    adminRpc.mockResolvedValue({ data: start, error: null });
    sessionsCreate.mockResolvedValue({ id: "cs_2", url: "https://x", amount_total: 5000, payment_method_types: ["card", "us_bank_account"] });
    sessionsExpire.mockResolvedValue({});
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await checkout(post(), ctx())).status).toBe(502);
    expect(sessionsExpire).toHaveBeenCalledWith("cs_2");
  });

  it("maps balance_settled and balance_not_found", async () => {
    adminRpc.mockResolvedValue({ data: null, error: { message: "balance_settled" } });
    expect((await checkout(post(), ctx())).status).toBe(409);
    adminRpc.mockResolvedValue({ data: null, error: { message: "balance_not_found" } });
    expect((await checkout(post(), ctx())).status).toBe(404);
  });
});

describe("POST /api/payments/balances/:id/offset", () => {
  it("offsets with the user's session", async () => {
    userRpc.mockResolvedValue({ data: { status: "offset", amountCents: 5000 }, error: null });
    const res = await offset(post(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "offset", amountCents: 5000 });
    expect(userRpc).toHaveBeenCalledWith("offset_renter_balance", { target: BAL });
  });

  it("409 offset_unavailable with the server message", async () => {
    userRpc.mockResolvedValue({ data: null, error: { message: "offset_unavailable" } });
    const res = await offset(post(), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "offset_unavailable" });
  });
});
