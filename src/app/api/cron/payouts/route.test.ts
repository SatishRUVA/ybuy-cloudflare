// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc }) }));
const stripe = {
  charges: { retrieve: vi.fn() },
  transfers: { create: vi.fn(), list: vi.fn(), createReversal: vi.fn() },
  paymentIntents: { retrieve: vi.fn() },
  balanceTransactions: { retrieve: vi.fn() },
};
vi.mock("@/lib/payments/stripe", () => ({ getStripe: () => stripe }));

import { POST } from "./route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const ITEM = {
  id: "80000000-0000-4000-8000-000000000001",
  bookingId: BOOKING,
  kind: "rental_share",
  destination: "acct_1",
  amountCents: 1000,
  sourceChargeId: null,
  transferGroup: `booking_${BOOKING}`,
  attempt: 1,
};
const none = { pendingTransfers: [], missingFees: [], moneyCheckFailures: [] };

const call = (auth?: string) =>
  POST(new Request("http://x.test/api/cron/payouts", { method: "POST", headers: auth ? { authorization: auth } : {} }));

const db = (data: Record<string, unknown>) =>
  rpc.mockImplementation(async (fn: string) => ({
    data: data[fn] ?? (fn === "claim_due_reversals" ? [] : { outcome: "transferred" }),
    error: null,
  }));

const empty = async function* () {};

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron_secret_value");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
  stripe.transfers.list.mockImplementation(empty);
  stripe.transfers.create.mockResolvedValue({ id: "tr_new" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("rejects a missing or wrong secret", async () => {
  expect((await call()).status).toBe(401);
  expect((await call("Bearer nope")).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it("sends due transfers and records the result", async () => {
  db({ claim_due_transfers: [ITEM], payout_reconcile_candidates: none });
  const res = await call("Bearer cron_secret_value");
  expect(await res.json()).toMatchObject({ sent: 1, errors: 0 });
  expect(rpc).toHaveBeenCalledWith("record_transfer_result", {
    p_id: ITEM.id,
    p_transfer_id: "tr_new",
    p_ok: true,
    p_error: null,
    p_retryable: true,
  });
});

it("no answer from Stripe leaves the item pending (not recorded)", async () => {
  db({ claim_due_transfers: [ITEM], payout_reconcile_candidates: none });
  stripe.transfers.create.mockRejectedValue(Object.assign(new Error("timeout"), { type: "StripeConnectionError" }));
  expect(await (await call("Bearer cron_secret_value")).json()).toMatchObject({ sent: 0, deferred: 1 });
  expect(rpc.mock.calls.map((c) => c[0])).not.toContain("record_transfer_result");
});

it("crash recovery: a stale pending item is resent with the same key within 24h", async () => {
  db({
    claim_due_transfers: [],
    payout_reconcile_candidates: { ...none, pendingTransfers: [{ ...ITEM, claimedAt: new Date().toISOString() }] },
  });
  expect(await (await call("Bearer cron_secret_value")).json()).toMatchObject({ sent: 1, reconciled: 1 });
  expect(stripe.transfers.create).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: `transfer:${ITEM.id}` });
});

it("after 24h it is found by metadata in the transfer group", async () => {
  const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  db({ claim_due_transfers: [], payout_reconcile_candidates: { ...none, pendingTransfers: [{ ...ITEM, claimedAt: old }] } });
  stripe.transfers.list.mockImplementation(async function* () {
    yield { id: "tr_found", metadata: { owner_transfer_id: ITEM.id } };
  });
  await call("Bearer cron_secret_value");
  expect(stripe.transfers.create).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledWith("record_transfer_result", expect.objectContaining({ p_transfer_id: "tr_found", p_ok: true }));
});

it("backfills a missing charge fee", async () => {
  db({
    claim_due_transfers: [],
    payout_reconcile_candidates: { ...none, missingFees: [{ bookingId: BOOKING, paymentIntentId: "pi_1", chargeId: null }] },
  });
  stripe.paymentIntents.retrieve.mockResolvedValue({
    id: "pi_1",
    latest_charge: { id: "ch_1", payment_intent: "pi_1", balance_transaction: { fee: 67 } },
  });
  expect(await (await call("Bearer cron_secret_value")).json()).toMatchObject({ fees: 1 });
  expect(rpc).toHaveBeenCalledWith("record_charge_fee", {
    p_payment_intent: "pi_1",
    p_charge_id: "ch_1",
    p_fee_cents: 67,
    p_actor: "cron",
  });
});

it("backfills a confirmed extension's missing charge id and fee", async () => {
  const extensionId = "60000000-0000-4000-8000-000000000002";
  db({
    claim_due_transfers: [],
    payout_reconcile_candidates: {
      ...none,
      extensionsMissingCharge: [{ extensionId, bookingId: BOOKING, paymentIntentId: "pi_extension" }],
    },
    record_extra_charge_fee: { outcome: "recorded", bookingId: BOOKING },
  });
  stripe.paymentIntents.retrieve.mockResolvedValue({
    id: "pi_extension",
    latest_charge: {
      id: "ch_extension",
      payment_intent: "pi_extension",
      balance_transaction: { fee: 67 },
    },
  });
  const response = await call("Bearer cron_secret_value");
  expect(await response.json()).toMatchObject({ extensionCharges: 1, fees: 1, errors: 0 });
  expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_extension", {
    expand: ["latest_charge.balance_transaction"],
  });
  expect(rpc).toHaveBeenCalledWith("record_extra_charge_fee", {
    p_payment_intent: "pi_extension",
    p_charge_id: "ch_extension",
    p_fee_cents: 67,
    p_actor: "cron",
  });
});

it("500 when the database fails", async () => {
  rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
  expect((await call("Bearer cron_secret_value")).status).toBe(500);
});

it("sends queued reversals with a stable key and records the transfer's new amount_reversed", async () => {
  const REV = { id: "90000000-0000-4000-8000-000000000001", transferId: "tr_1", bookingId: BOOKING, amountCents: 300 };
  db({ claim_due_transfers: [], claim_due_reversals: [REV], payout_reconcile_candidates: none });
  stripe.transfers.createReversal.mockResolvedValue({ id: "trr_1", transfer: { id: "tr_1", amount_reversed: 300 } });
  const res = await call("Bearer cron_secret_value");
  expect(await res.json()).toMatchObject({ reversed: 1, errors: 0 });
  expect(stripe.transfers.createReversal).toHaveBeenCalledWith(
    "tr_1",
    expect.objectContaining({ amount: 300, expand: ["transfer"] }),
    { idempotencyKey: `reversal:${REV.id}` },
  );
  expect(rpc).toHaveBeenCalledWith("record_reversal_result", {
    p_id: REV.id,
    p_reversal_id: "trr_1",
    p_ok: true,
    p_error: null,
    p_amount_reversed: 300,
  });
});

it("a reversal with no answer from Stripe is left for the next run", async () => {
  const REV = { id: "90000000-0000-4000-8000-000000000002", transferId: "tr_1", bookingId: BOOKING, amountCents: 300 };
  db({ claim_due_transfers: [], claim_due_reversals: [REV], payout_reconcile_candidates: none });
  stripe.transfers.createReversal.mockRejectedValue(Object.assign(new Error("down"), { type: "StripeConnectionError" }));
  expect(await (await call("Bearer cron_secret_value")).json()).toMatchObject({ reversed: 0, deferred: 1 });
  expect(rpc).not.toHaveBeenCalledWith("record_reversal_result", expect.anything());
});
