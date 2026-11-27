// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));
import { chargeStripeFee, feeOfCharge, paymentIntentFee } from "./fees";

const stripe = {
  charges: { retrieve: vi.fn() },
  balanceTransactions: { retrieve: vi.fn() },
  paymentIntents: { retrieve: vi.fn() },
};
const s = stripe as unknown as Stripe;

beforeEach(() => vi.resetAllMocks());

it("reads the fee from an expanded balance transaction", async () => {
  stripe.charges.retrieve.mockResolvedValue({ id: "ch_1", payment_intent: "pi_1", balance_transaction: { fee: 67 } });
  expect(await chargeStripeFee(s, "ch_1")).toEqual({ chargeId: "ch_1", paymentIntentId: "pi_1", feeCents: 67 });
  expect(stripe.charges.retrieve).toHaveBeenCalledWith("ch_1", { expand: ["balance_transaction"] });
});

it("retrieves a balance transaction given by id; null while not ready", async () => {
  stripe.balanceTransactions.retrieve.mockResolvedValue({ fee: 12 });
  const ch = { id: "ch_2", payment_intent: { id: "pi_2" }, balance_transaction: "txn_2" } as unknown as Stripe.Charge;
  expect((await feeOfCharge(s, ch)).feeCents).toBe(12);
  const pending = { id: "ch_3", payment_intent: "pi_3", balance_transaction: null } as unknown as Stripe.Charge;
  expect((await feeOfCharge(s, pending)).feeCents).toBeNull();
});

it("backfills from a PaymentIntent's latest charge", async () => {
  stripe.paymentIntents.retrieve.mockResolvedValue({
    id: "pi_4",
    latest_charge: { id: "ch_4", payment_intent: "pi_4", balance_transaction: { fee: 40 } },
  });
  expect(await paymentIntentFee(s, "pi_4")).toEqual({ chargeId: "ch_4", paymentIntentId: "pi_4", feeCents: 40 });
  stripe.paymentIntents.retrieve.mockResolvedValue({ id: "pi_5", latest_charge: null });
  expect(await paymentIntentFee(s, "pi_5")).toBeNull();
});
