// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
const adminRpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc: adminRpc }) }));
const createLoginLink = vi.fn();
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => ({ accounts: { createLoginLink } }) }));

import { POST as dashboardLink } from "@/app/api/owner/connect/dashboard-link/route";
import { GET } from "./route";

const SUMMARY = {
  pendingCents: 1000, scheduledCents: 0, nextEligibleAt: null, accruingCents: 0, onHoldCents: 0,
  paidCents: 0, paidLast30Cents: 0, deductionsCents: 0, payoutsEnabled: false, cancelReview: false,
};
const PAGE = { tab: "scheduled", page: 2, pageSize: 10, total: 11, rows: [], deductions: [] };
const get = (qs = "") => GET(new Request(`http://x.test/api/owner/earnings${qs}`));

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "00000000-0000-4000-8000-00000000000a" } } });
  rpc.mockImplementation(async (fn: string) => ({ data: fn === "owner_earnings_summary" ? SUMMARY : PAGE, error: null }));
});
afterEach(() => vi.clearAllMocks());

it("returns the summary and the requested tab page", async () => {
  const res = await get("?tab=scheduled&page=2");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ summary: SUMMARY, page: PAGE });
  expect(rpc).toHaveBeenCalledWith("owner_earnings_bookings", { p_tab: "scheduled", p_page: 2 });
});

it("400 on a bad tab, 401 signed out, 502 on a database error", async () => {
  expect((await get("?tab=all")).status).toBe(400);
  getUser.mockResolvedValueOnce({ data: { user: null } });
  expect((await get()).status).toBe(401);
  rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
  expect((await get()).status).toBe(502);
});

it("dashboard link: 409 until onboarded, then a Stripe login link", async () => {
  adminRpc.mockResolvedValueOnce({ data: null, error: null });
  expect((await dashboardLink()).status).toBe(409);
  adminRpc.mockResolvedValueOnce({
    data: { accountId: "acct_1", detailsSubmitted: true, payoutsEnabled: true, chargesEnabled: true, requirementsDue: [] },
    error: null,
  });
  createLoginLink.mockResolvedValueOnce({ url: "https://connect.stripe.com/express/x" });
  const res = await dashboardLink();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ url: "https://connect.stripe.com/express/x" });
  expect(createLoginLink).toHaveBeenCalledWith("acct_1");
});
