import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError, checkoutSessionExpiry, offersOnlyCards } from "./checkout";

/**
 * Phase 9d: renter balances (a late fee or damage charge the card could not collect). The
 * database decides amounts, keys and who may pay or offset; this module only talks to Stripe.
 */
import { PAY_NOW_URL } from "./pay-now";

export { PAY_NOW_URL };

export const BalanceSchema = z.object({
  id: z.uuid(),
  bookingId: z.uuid(),
  listingTitle: z.string(),
  kind: z.enum(["late_fee", "damage"]),
  amountCents: z.number().int(),
  remainingCents: z.number().int(),
  createdAt: z.string(),
  canOffset: z.boolean(),
});
export type Balance = z.infer<typeof BalanceSchema>;

export const BalancesSchema = z.object({
  totalCents: z.number().int(),
  offsetAvailableCents: z.number().int(),
  items: z.array(BalanceSchema),
});
export type Balances = z.infer<typeof BalancesSchema>;

export const BALANCE_ERROR_STATUS = {
  balance_not_found: 404,
  balance_settled: 409,
  offset_unavailable: 409,
} as const;
export type BalanceErrorCode = keyof typeof BALANCE_ERROR_STATUS;
export const BALANCE_ERROR_MESSAGE: Record<BalanceErrorCode, string> = {
  balance_not_found: "We couldn't find this balance.",
  balance_settled: "This balance is already settled.",
  offset_unavailable: "Your upcoming payouts don't cover this balance. Pay it by card instead.",
};

export class BalanceError extends Error {
  constructor(readonly code: BalanceErrorCode) {
    super(code);
  }
  get status() {
    return BALANCE_ERROR_STATUS[this.code];
  }
  toBody() {
    return { error: this.code, message: BALANCE_ERROR_MESSAGE[this.code] };
  }
}

const isBalanceCode = (s: string): s is BalanceErrorCode => s in BALANCE_ERROR_STATUS;

async function call(db: RpcClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const code = error.message.trim();
    if (isBalanceCode(code)) throw new BalanceError(code);
    throw new PaymentError(`${fn}: ${error.message}`);
  }
  return data;
}

/** The signed-in renter's open balances (user client). */
export const listBalances = async (db: RpcClient) => BalancesSchema.parse(await call(db, "my_balances", {}));

/** Deducts a balance from the caller's own scheduled or accruing payouts (user client). */
export const offsetBalance = async (db: RpcClient, balanceId: string) =>
  z.object({ status: z.literal("offset"), amountCents: z.number().int() }).parse(
    await call(db, "offset_renter_balance", { target: balanceId }),
  );

const StartSchema = z.object({
  balanceId: z.uuid(),
  bookingId: z.uuid(),
  kind: z.enum(["late_fee", "damage"]),
  amountCents: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
  expiresMinutes: z.number().int().positive(),
  listingTitle: z.string(),
  customerId: z.string().nullable(),
});

const KIND_LABEL = { late_fee: "Late fee", damage: "Damage" } as const;

/**
 * Stripe Checkout for one balance (cards only, key balance:<id>:<attempt>). The webhook
 * (checkout.session.completed, metadata kind=balance) marks it paid. `db` is the service role.
 */
export async function startBalanceCheckout(
  deps: { db: RpcClient; stripe: Stripe },
  balanceId: string,
  renterId: string,
  opts: { siteUrl: string; paymentMethodConfig?: string; nowMs?: number },
): Promise<{ url: string }> {
  const ctx = StartSchema.parse(await call(deps.db, "balance_checkout_start", { p_balance: balanceId, p_renter: renterId }));
  const site = opts.siteUrl.replace(/\/$/, "");
  const session = await deps.stripe.checkout.sessions.create(
    {
      mode: "payment",
      ...(ctx.customerId ? { customer: ctx.customerId } : {}),
      client_reference_id: ctx.balanceId,
      metadata: { kind: "balance", balance_id: ctx.balanceId, booking_id: ctx.bookingId },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: ctx.amountCents,
            product_data: { name: `${KIND_LABEL[ctx.kind]}: ${ctx.listingTitle}` },
          },
        },
      ],
      ...(opts.paymentMethodConfig ? { payment_method_configuration: opts.paymentMethodConfig } : {}),
      payment_intent_data: {
        transfer_group: `booking_${ctx.bookingId}`,
        metadata: { kind: "balance", balance_id: ctx.balanceId, booking_id: ctx.bookingId },
      },
      expires_at: checkoutSessionExpiry(opts.nowMs ?? Date.now(), ctx.expiresMinutes),
      success_url: `${site}${PAY_NOW_URL}?paid=1`,
      cancel_url: `${site}${PAY_NOW_URL}`,
    },
    { idempotencyKey: ctx.idempotencyKey },
  );
  if (!session.url || session.amount_total !== ctx.amountCents || !offersOnlyCards(session.payment_method_types)) {
    await deps.stripe.checkout.sessions.expire(session.id).catch(() => undefined);
    throw new PaymentError(`balance session ${session.id} rejected (amount or payment methods)`);
  }
  await call(deps.db, "balance_checkout_opened", { p_balance: ctx.balanceId, p_session: session.id });
  return { url: session.url };
}
