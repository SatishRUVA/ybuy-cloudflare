// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/payments/stripe", async () => {
  const S = (await import("stripe")).default;
  const client = new S("sk_test_unit", { httpClient: S.createFetchHttpClient() });
  return { getStripe: () => client, stripeCrypto: S.createSubtleCryptoProvider() };
});

import { getStripe } from "@/lib/payments/stripe";
import { POST } from "./route";

const stripe = getStripe()!;
const SECRET = "whsec_connect_unit";
const OWNER = "00000000-0000-4000-8000-00000000000a";

const accountUpdated = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  object: "event",
  type: "account.updated",
  account: "acct_1",
  created: 1_800_000_000,
  data: {
    object: {
      id: "acct_1",
      object: "account",
      details_submitted: true,
      payouts_enabled: false,
      charges_enabled: false,
      requirements: { currently_due: ["external_account"] },
      ...o,
    },
  },
});

async function deliver(event: object, secret = SECRET) {
  const payload = JSON.stringify(event);
  const header = await stripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  const res = await POST(
    new Request("http://x.test/api/stripe/connect-webhook", {
      method: "POST",
      headers: { "stripe-signature": header, "content-type": "application/json" },
      body: payload,
    }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const outcome = (o: Record<string, unknown>) =>
  rpc.mockImplementation(async (fn: string) =>
    fn === "apply_connect_account_update" ? { data: o, error: null } : { data: [], error: null },
  );

beforeEach(() => {
  vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_payments_other");
  vi.stubEnv("RESEND_API_KEY", "");
  rpc.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/stripe/connect-webhook", () => {
  it("bad signature (including the payments endpoint's secret): 400 and nothing applied", async () => {
    expect((await deliver(accountUpdated("evt_1"), "whsec_wrong")).status).toBe(400);
    expect((await deliver(accountUpdated("evt_1"), "whsec_payments_other")).status).toBe(400);
    expect((await POST(new Request("http://x.test", { method: "POST", body: "{}" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("account.updated applies the flags with the event id and time; a payout change pauses listings", async () => {
    outcome({ outcome: "updated", ownerId: OWNER, payoutsEnabled: false, changed: true, paused: 2, emailQueued: true });
    const res = await deliver(accountUpdated("evt_1"));
    expect(res).toEqual({ status: 200, json: { received: true, outcome: "updated" } });
    expect(rpc).toHaveBeenCalledWith("apply_connect_account_update", {
      p_account_id: "acct_1",
      p_details_submitted: true,
      p_payouts_enabled: false,
      p_charges_enabled: false,
      p_requirements_due: ["external_account"],
      p_observed_at: new Date(1_800_000_000_000).toISOString(),
      p_event_id: "evt_1",
      p_event_type: "account.updated",
    });
  });

  it("duplicate delivery is acknowledged with no side effects", async () => {
    outcome({ outcome: "duplicate" });
    const res = await deliver(accountUpdated("evt_1"));
    expect(res.json.outcome).toBe("duplicate");
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("deauthorization is applied as payouts off", async () => {
    outcome({ outcome: "updated", ownerId: OWNER, payoutsEnabled: false, changed: true });
    await deliver({
      id: "evt_2",
      object: "event",
      type: "account.application.deauthorized",
      account: "acct_1",
      created: 1_800_000_000,
      data: { object: { id: "ca_1", object: "application" } },
    });
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_account_id: "acct_1", p_payouts_enabled: false, p_event_id: "evt_2" });
  });

  it("database failure returns 500 so Stripe retries; other types are ignored", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "connection reset" } });
    expect((await deliver(accountUpdated("evt_3"))).status).toBe(500);
    rpc.mockReset();
    const res = await deliver({ id: "evt_4", object: "event", type: "payout.paid", created: 1, data: { object: {} } });
    expect(res.json.outcome).toBe("ignored");
    expect(rpc).not.toHaveBeenCalled();
  });
});
