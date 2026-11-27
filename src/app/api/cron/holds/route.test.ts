// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc }) }));
const stripe = { paymentIntents: { create: vi.fn(), cancel: vi.fn(), retrieve: vi.fn() } };
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => stripe }));

import { POST } from "./route";

const call = (auth?: string) =>
  POST(new Request("http://x.test/api/cron/holds", { method: "POST", headers: auth ? { authorization: auth } : {} }));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron_secret_value");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
  rpc.mockImplementation(async () => ({ data: [], error: null }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("rejects a missing or wrong secret", async () => {
  expect((await call()).status).toBe(401);
  expect((await call("Bearer nope")).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it("runs placements, renewals, releases and reminders", async () => {
  const res = await call("Bearer cron_secret_value");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ placed: 0, renewed: 0, released: 0, reminders: 0, errors: 0 });
  expect(rpc.mock.calls.map((c) => c[0])).toEqual([
    "hold_candidates",
    "hold_renewal_candidates",
    "hold_release_candidates",
    "hold_reminder_candidates",
  ]);
});

it("500 when the database fails", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
  expect((await call("Bearer cron_secret_value")).status).toBe(500);
});
