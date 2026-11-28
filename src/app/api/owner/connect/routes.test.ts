// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({
    rpc,
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { first_name: "Olivia", last_name: "Owner", city: "Omaha", postal_code: "68132" },
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: async () => ({ auth: { getUser } }) }));
vi.mock("@/lib/payments/stripe", async () => {
  const S = (await import("stripe")).default;
  const client = new S("sk_test_unit", { httpClient: S.createFetchHttpClient() });
  return { getStripe: () => client, stripeCrypto: S.createSubtleCryptoProvider() };
});

import { getStripe } from "@/lib/payments/stripe";
import { GET as refresh } from "@/app/(site)/owner/connect/refresh/route";
import { GET as returned } from "@/app/(site)/owner/connect/return/route";
import { POST as account } from "./account/route";
import { POST as link } from "./link/route";

const stripe = getStripe()!;
const accountsCreate = vi.spyOn(stripe.v2.core.accounts, "create");
const accountsRetrieve = vi.spyOn(stripe.accounts, "retrieve");
const linksCreate = vi.spyOn(stripe.accountLinks, "create");

const OWNER = "00000000-0000-4000-8000-00000000000a";
const stored = (o: Record<string, unknown> = {}) => ({
  accountId: "acct_1",
  detailsSubmitted: false,
  payoutsEnabled: false,
  chargesEnabled: false,
  requirementsDue: [],
  ...o,
});

/** Fake DB: one payout account row kept between calls. */
function fakeDb(initial: Record<string, unknown> | null = null) {
  let row = initial;
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "payout_account_for") return { data: row, error: null };
    if (fn === "record_payout_account") {
      row ??= stored({ accountId: args.p_account_id });
      return { data: row, error: null };
    }
    if (fn === "apply_connect_account_update")
      return {
        data: { outcome: "updated", ownerId: OWNER, payoutsEnabled: Boolean(args.p_payouts_enabled), changed: true },
        error: null,
      };
    return { data: null, error: { message: `unexpected ${fn}` } };
  });
}

const req = (path: string) => new Request(`http://x.test${path}`, { method: path.startsWith("/api") ? "POST" : "GET" });

beforeEach(() => {
  rpc.mockReset();
  accountsCreate.mockReset();
  accountsRetrieve.mockReset();
  linksCreate.mockReset();
  getUser.mockResolvedValue({ data: { user: { id: OWNER, email: "owner@example.com" } } });
});

describe("POST /api/owner/connect/account", () => {
  it("creates one Express account per owner and returns the stored one afterwards", async () => {
    fakeDb();
    accountsCreate.mockResolvedValue({ id: "acct_1" } as never);
    const first = await account(req("/api/owner/connect/account"));
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ account: stored() });
    expect(accountsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        dashboard: "express",
        contact_email: "owner@example.com",
        identity: expect.objectContaining({
          country: "us",
          entity_type: "individual",
          individual: expect.objectContaining({ given_name: "Olivia", surname: "Owner" }),
        }),
        defaults: expect.objectContaining({ profile: expect.objectContaining({ product_description: expect.any(String) }) }),
        metadata: { owner_id: OWNER },
      }),
      { idempotencyKey: `connect-account:${OWNER}` },
    );
    const again = await account(req("/api/owner/connect/account"));
    expect(again.status).toBe(200);
    expect(accountsCreate).toHaveBeenCalledTimes(1);
  });

  it("signed out: 401 and no Stripe call", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await account(req("/api/owner/connect/account"))).status).toBe(401);
    expect(accountsCreate).not.toHaveBeenCalled();
  });
});

describe("POST /api/owner/connect/link", () => {
  it("returns a one-time onboarding URL with our return and refresh pages", async () => {
    fakeDb(stored());
    linksCreate.mockResolvedValue({ url: "https://connect.stripe.test/setup/1" } as Stripe.Response<Stripe.AccountLink>);
    const res = await link(req("/api/owner/connect/link"));
    expect(await res.json()).toEqual({ url: "https://connect.stripe.test/setup/1" });
    expect(linksCreate).toHaveBeenCalledWith({
      account: "acct_1",
      type: "account_onboarding",
      refresh_url: "http://x.test/owner/connect/refresh",
      return_url: "http://x.test/owner/connect/return",
      collection_options: { fields: "currently_due", future_requirements: "omit" },
    });
  });

  it("409 before an account exists", async () => {
    fakeDb();
    expect((await link(req("/api/owner/connect/link"))).status).toBe(409);
  });
});

describe("GET /owner/connect/refresh", () => {
  it("redirects to a fresh onboarding link", async () => {
    fakeDb(stored());
    linksCreate.mockResolvedValue({ url: "https://connect.stripe.test/setup/2" } as Stripe.Response<Stripe.AccountLink>);
    const res = await refresh(req("/owner/connect/refresh"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://connect.stripe.test/setup/2");
  });

  it("without an account goes back to /owner/become; signed out goes to sign-in", async () => {
    fakeDb();
    expect((await refresh(req("/owner/connect/refresh"))).headers.get("location")).toBe("http://x.test/owner/become");
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await refresh(req("/owner/connect/refresh"))).headers.get("location")).toBe(
      "http://x.test/sign-in?next=%2Fowner%2Fconnect%2Frefresh",
    );
  });
});

describe("GET /owner/connect/return", () => {
  it("applies the account's live state and reports complete or pending", async () => {
    fakeDb(stored());
    accountsRetrieve.mockResolvedValue({
      id: "acct_1",
      details_submitted: true,
      payouts_enabled: true,
      charges_enabled: false,
      requirements: { currently_due: [] },
    } as unknown as Stripe.Response<Stripe.Account>);
    const res = await returned(req("/owner/connect/return"));
    expect(res.headers.get("location")).toBe("http://x.test/owner/become?connect=complete");
    expect(rpc).toHaveBeenCalledWith(
      "apply_connect_account_update",
      expect.objectContaining({
        p_account_id: "acct_1",
        p_details_submitted: true,
        p_payouts_enabled: true,
        p_event_id: null,
      }),
    );

    accountsRetrieve.mockResolvedValue({
      id: "acct_1",
      details_submitted: true,
      payouts_enabled: false,
      requirements: { currently_due: ["external_account"] },
    } as unknown as Stripe.Response<Stripe.Account>);
    expect((await returned(req("/owner/connect/return"))).headers.get("location")).toBe(
      "http://x.test/owner/become?connect=pending",
    );
  });

  it("a Stripe failure lands on the error state", async () => {
    fakeDb(stored());
    accountsRetrieve.mockRejectedValue(new Error("stripe down"));
    expect((await returned(req("/owner/connect/return"))).headers.get("location")).toBe(
      "http://x.test/owner/become?connect=error",
    );
  });
});
