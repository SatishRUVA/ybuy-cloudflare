// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));
import { classifyTransferError, findOrResendTransfer, sendTransfer, transferKey, type TransferItem } from "./transfers";

const ITEM: TransferItem = {
  id: "80000000-0000-4000-8000-000000000001",
  bookingId: "60000000-0000-4000-8000-000000000001",
  kind: "rental_share",
  destination: "acct_123",
  amountCents: 1000,
  sourceChargeId: "ch_1",
  transferGroup: "booking_60000000-0000-4000-8000-000000000001",
  attempt: 1,
};

const listOf = (rows: Array<Partial<Stripe.Transfer>>) => {
  async function* gen() {
    for (const r of rows) yield r as Stripe.Transfer;
  }
  return gen();
};

const stripe = {
  charges: { retrieve: vi.fn() },
  transfers: { create: vi.fn(), list: vi.fn() },
};
const s = stripe as unknown as Stripe;

beforeEach(() => {
  vi.resetAllMocks();
  stripe.charges.retrieve.mockResolvedValue({ id: "ch_1", amount: 1277, amount_refunded: 0 });
  stripe.transfers.list.mockImplementation(() => listOf([]));
  stripe.transfers.create.mockResolvedValue({ id: "tr_1" });
});

it("uses a stable key per item and passes source, group and metadata", async () => {
  expect(await sendTransfer(s, ITEM)).toEqual({ status: "sent", transferId: "tr_1" });
  expect(stripe.transfers.create).toHaveBeenCalledWith(
    {
      amount: 1000,
      currency: "usd",
      destination: "acct_123",
      transfer_group: ITEM.transferGroup,
      source_transaction: "ch_1",
      metadata: { owner_transfer_id: ITEM.id, booking_id: ITEM.bookingId, kind: "rental_share" },
    },
    { idempotencyKey: transferKey(ITEM.id) },
  );
  expect(transferKey(ITEM.id)).toBe(`transfer:${ITEM.id}`);
});

it("refuses an amount above charge − refunded − already transferred from it", async () => {
  stripe.charges.retrieve.mockResolvedValue({ id: "ch_1", amount: 1277, amount_refunded: 200 });
  stripe.transfers.list.mockImplementation(() =>
    listOf([{ id: "tr_x", amount: 100, amount_reversed: 0, source_transaction: "ch_1", metadata: {} }]),
  );
  const out = await sendTransfer(s, ITEM);
  expect(out.status).toBe("retryable");
  expect(stripe.transfers.create).not.toHaveBeenCalled();
});

it("without a source charge, skips the check (platform balance)", async () => {
  await sendTransfer(s, { ...ITEM, sourceChargeId: null });
  expect(stripe.charges.retrieve).not.toHaveBeenCalled();
  expect(stripe.transfers.create.mock.calls[0]![0]).not.toHaveProperty("source_transaction");
});

it("classifies errors: no answer, retryable, fatal", () => {
  expect(classifyTransferError({ type: "StripeConnectionError", message: "x" }).status).toBe("unknown");
  expect(classifyTransferError({ type: "StripeAPIError", statusCode: 500 }).status).toBe("unknown");
  expect(classifyTransferError({ type: "StripeRateLimitError", statusCode: 429 }).status).toBe("retryable");
  expect(classifyTransferError({ type: "StripeInvalidRequestError", code: "balance_insufficient" }).status).toBe(
    "retryable",
  );
  expect(classifyTransferError({ type: "StripeInvalidRequestError", code: "parameter_invalid_integer" }).status).toBe(
    "fatal",
  );
  expect(classifyTransferError({ type: "StripeIdempotencyError" }).status).toBe("fatal");
});

it("reconcile: within 24h resends with the same key; after 24h finds it by metadata", async () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  await findOrResendTransfer(s, { ...ITEM, claimedAt: "2026-12-01T11:00:00Z" }, now);
  expect(stripe.transfers.create).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: transferKey(ITEM.id) });

  stripe.transfers.create.mockClear();
  stripe.transfers.list.mockImplementation(() =>
    listOf([{ id: "tr_old", metadata: { owner_transfer_id: ITEM.id } }]),
  );
  expect(await findOrResendTransfer(s, { ...ITEM, claimedAt: "2026-11-29T11:00:00Z" }, now)).toEqual({
    status: "sent",
    transferId: "tr_old",
  });
  expect(stripe.transfers.create).not.toHaveBeenCalled();

  stripe.transfers.list.mockImplementation(() => listOf([]));
  expect((await findOrResendTransfer(s, { ...ITEM, claimedAt: "2026-11-29T11:00:00Z" }, now)).status).toBe("retryable");
});
