// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => ({ paymentIntents: {} }) }));

import { POST } from "./route";

const call = (auth?: string) =>
  POST(new Request("http://x.test/api/cron/charges", { method: "POST", headers: auth ? { authorization: auth } : {} }));

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron_secret_value");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
  rpc.mockImplementation(async (fn: string) => ({ data: fn === "expire_damage_claims" ? 1 : [], error: null }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("401 without the cron secret", async () => {
  expect((await call()).status).toBe(401);
  expect((await call("Bearer wrong")).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it("runs the charges and returns the summary", async () => {
  const res = await call("Bearer cron_secret_value");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ claimsExpired: 1, captured: 0, charged: 0, needsAction: 0, movedToBalance: 0, errors: 0 });
});

it("500 when the database fails", async () => {
  rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
  expect((await call("Bearer cron_secret_value")).status).toBe(500);
});
