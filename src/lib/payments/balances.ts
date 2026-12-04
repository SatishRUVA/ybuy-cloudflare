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
  in_progress: 409,
  already_paid: 409,
  offset_unavailable: 409,
} as const;
export type BalanceErrorCode = keyof typeof BALANCE_ERROR_STATUS;
export const BALANCE_ERROR_MESSAGE: Record<BalanceErrorCode, string> = {
  balance_not_found: "We couldn't find this balance.",
  balance_settled: "This balance is already settled.",
  in_progress: "Opening payment…",
  already_paid: "This payment is already complete. Please allow a moment for it to be recorded.",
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
  checkoutAttempt: z.number().int().positive(),
  expiresMinutes: z.number().int().positive(),
  listingTitle: z.string(),
  customerId: z.string().nullable(),
  createStartedAt: z.string().optional(),
  openSession: z.object({ id: z.string(), url: z.string().url(), expiresAt: z.string() }).optional(),
  previousSessionId: z.string().nullable().optional(),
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
  const result = await call(deps.db, "balance_checkout_start", { p_balance: balanceId, p_renter: renterId });
  if (z.object({ outcome: z.literal("in_progress") }).safeParse(result).success) {
    throw new BalanceError("in_progress");
  }
  const ctx = StartSchema.parse(result);
  if (ctx.openSession) return { url: ctx.openSession.url };

  if (ctx.previousSessionId) {
    const previous = await deps.stripe.checkout.sessions.retrieve(ctx.previousSessionId);
    if (previous.payment_status === "paid") throw new BalanceError("already_paid");
    const closed = previous.status === "open"
      ? await deps.stripe.checkout.sessions.expire(ctx.previousSessionId)
      : previous;
    if (closed.payment_status === "paid") throw new BalanceError("already_paid");
    if (closed.status !== "expired") {
      throw new PaymentError(`previous balance session ${ctx.previousSessionId} is ${previous.status ?? "unknown"}`);
    }
  }

  const site = opts.siteUrl.replace(/\/$/, "");
  const expiresAt = checkoutSessionExpiry(
    ctx.createStartedAt ? Date.parse(ctx.createStartedAt) : (opts.nowMs ?? Date.now()),
    ctx.expiresMinutes,
  );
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
      expires_at: expiresAt,
      success_url: `${site}${PAY_NOW_URL}?paid=1`,
      cancel_url: `${site}${PAY_NOW_URL}`,
    },
    { idempotencyKey: ctx.idempotencyKey },
  );
  if (session.payment_status === "paid") throw new BalanceError("already_paid");
  if (session.status === "expired" || !session.url || session.amount_total !== ctx.amountCents || !offersOnlyCards(session.payment_method_types)) {
    const closed = session.status === "expired" ? session : await deps.stripe.checkout.sessions.expire(session.id);
    if (closed.status !== "expired" || closed.payment_status === "paid") {
      throw new PaymentError(`balance session ${session.id} could not be safely closed`);
    }
    await call(deps.db, "balance_checkout_aborted", {
      p_balance: ctx.balanceId, p_session: session.id, p_attempt: ctx.checkoutAttempt,
    });
    throw new PaymentError(`balance session ${session.id} rejected (amount or payment methods)`);
  }
  await call(deps.db, "balance_checkout_opened", {
    p_balance: ctx.balanceId,
    p_session: session.id,
    p_url: session.url,
    p_expires_at: new Date(expiresAt * 1000).toISOString(),
    p_attempt: ctx.checkoutAttempt,
  });
  return { url: session.url };
}
