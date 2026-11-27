import "server-only";
import type Stripe from "stripe";

export type ChargeFee = { chargeId: string; paymentIntentId: string | null; feeCents: number | null };

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));

/**
 * Stripe's fee on a charge, from its balance transaction. feeCents is null while the balance
 * transaction isn't ready yet (charge.updated delivers it later; reconciliation backfills).
 */
export async function feeOfCharge(stripe: Stripe, charge: Stripe.Charge): Promise<ChargeFee> {
  const bt = charge.balance_transaction;
  let feeCents: number | null = null;
  if (bt && typeof bt === "object") feeCents = bt.fee;
  else if (typeof bt === "string") feeCents = (await stripe.balanceTransactions.retrieve(bt)).fee;
  return { chargeId: charge.id, paymentIntentId: idOf(charge.payment_intent), feeCents };
}

/** Reads a charge with its balance transaction and returns its fee. */
export async function chargeStripeFee(stripe: Stripe, chargeId: string): Promise<ChargeFee> {
  const charge = await stripe.charges.retrieve(chargeId, { expand: ["balance_transaction"] });
  return feeOfCharge(stripe, charge);
}

/** The latest charge of a PaymentIntent and its fee (backfill when only the PaymentIntent is known). */
export async function paymentIntentFee(stripe: Stripe, paymentIntentId: string): Promise<ChargeFee | null> {
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ["latest_charge.balance_transaction"],
  });
  const charge = pi.latest_charge;
  if (!charge) return null;
  if (typeof charge === "string") return chargeStripeFee(stripe, charge);
  return { ...(await feeOfCharge(stripe, charge)), paymentIntentId: pi.id };
}
