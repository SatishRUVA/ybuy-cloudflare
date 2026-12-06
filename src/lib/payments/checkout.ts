import { payNowExtra } from "./pay-now";
import "server-only";
import type Stripe from "stripe";
import type { RpcClient } from "@/lib/search/service";
import {
  CheckoutContextSchema,
  PAYMENT_ERROR_MESSAGE,
  PAYMENT_ERROR_STATUS,
  type CheckoutContext,
  type CheckoutResponse,
  type PaymentErrorCode,
} from "./schema";

export class PaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentError";
  }
}

export type PaymentFailure = {
  ok: false;
  status: number;
  body: { error: PaymentErrorCode; message: string; payNowUrl?: string };
};
export type StartCheckoutResult = { ok: true; value: CheckoutResponse } | PaymentFailure;

export function paymentFailure(code: PaymentErrorCode): PaymentFailure {
  return {
    ok: false,
    status: PAYMENT_ERROR_STATUS[code],
    body: { error: code, message: PAYMENT_ERROR_MESSAGE[code], ...payNowExtra(code) },
  };
}

/** An open session is reused only if the renter still has time to pay in it. */
const REUSE_MIN_REMAINING_MS = 60_000;

/**
 * Checkout Session expiry (unix seconds). Stripe needs at least 30 minutes after creation, so we
 * add 30 s for clock skew and request time, then round up to the whole minute: retries within
 * the same minute send identical parameters, which Stripe's idempotency keys require.
 */
export function checkoutSessionExpiry(nowMs: number, sessionMinutes: number): number {
  return Math.ceil((nowMs + sessionMinutes * 60_000 + 30_000) / 60_000) * 60;
}

/**
 * One Checkout line per non-zero part of the server's quote snapshot. Stripe lines can't be
 * negative, so the discount is folded into the rental line. The lines sum to totalCents exactly.
 */
export function checkoutLineItems(
  booking: CheckoutContext["booking"],
): Stripe.Checkout.SessionCreateParams.LineItem[] {
  const a = booking.amounts;
  const units = `${booking.quantity} ${booking.quantity === 1 ? "unit" : "units"}`;
  const parts: [string, number, string?][] = [
    [
      booking.listingTitle,
      a.rentalCents - a.discountCents,
      `Rental ${booking.startDate} to ${booking.endDate}, ${units}${a.discountCents > 0 ? " (discount applied)" : ""}`,
    ],
    ["Service fee", a.serviceFeeCents],
    ["Delivery", a.deliveryCents],
    ["Setup & installation", a.installationCents],
    ["Damage protection", a.protectionCents],
    ["Tax", a.taxCents],
  ];
  return parts
    .filter(([, cents]) => cents > 0)
    .map(([name, cents, description]) => ({
      quantity: 1,
      price_data: {
        currency: booking.currency,
        unit_amount: cents,
        product_data: { name, ...(description ? { description } : {}) },
      },
    }));
}

/**
 * Cards only (Apple Pay and Google Pay are cards). Slower methods such as bank debits can settle
 * after the hold ends, and Phase 8 needs a saved card for the deposit hold.
 */
export const ALLOWED_PAYMENT_METHOD_TYPES: readonly string[] = ["card"];

export function offersOnlyCards(types: readonly string[] | null | undefined): boolean {
  return !!types?.length && types.every((t) => ALLOWED_PAYMENT_METHOD_TYPES.includes(t));
}

export function buildCheckoutSessionParams(
  ctx: CheckoutContext & { customerId: string },
  opts: { siteUrl: string; expiresAt: number; paymentMethodConfig?: string },
): Stripe.Checkout.SessionCreateParams {
  const id = ctx.booking.id;
  const site = opts.siteUrl.replace(/\/$/, "");
  return {
    mode: "payment",
    customer: ctx.customerId,
    client_reference_id: id,
    metadata: { booking_id: id },
    line_items: checkoutLineItems(ctx.booking),
    ...(opts.paymentMethodConfig ? { payment_method_configuration: opts.paymentMethodConfig } : {}),
    payment_intent_data: {
      ...(ctx.booking.bookingMode === "request" ? { capture_method: "manual" as const } : {}),
      // Saves the card for the off-session security hold placed before handoff (Phase 8).
      setup_future_usage: "off_session",
      // Links the charge to the owner transfer made after Connect onboarding (Phase 9).
      transfer_group: `booking_${id}`,
      metadata: { booking_id: id, ...(ctx.booking.bookingMode === "request" ? { kind: "booking_request" } : {}) },
      description: `YBuy booking ${id.slice(0, 8)}`,
    },
    expires_at: opts.expiresAt,
    success_url: `${site}/bookings/${id}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/bookings/${id}/cancelled`,
  };
}

async function rpc(db: RpcClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new PaymentError(`${fn}: ${error.message}`);
  return data;
}

/**
 * Creates (or reuses) the Stripe Checkout Session for a renter's pending booking.
 * Amounts come only from the booking's server-side quote snapshot. `db` is the service-role
 * client. One open session per booking (DB unique index); idempotency key per booking attempt.
 */
export async function startCheckout(
  db: RpcClient,
  stripe: Stripe,
  renterId: string,
  bookingId: string,
  opts: { siteUrl: string; nowMs: number; paymentMethodConfig?: string },
): Promise<StartCheckoutResult> {
  const { data, error } = await db.rpc("checkout_context", { target: bookingId, renter: renterId });
  if (error) {
    if (error.message.trim() === "booking_not_found") return paymentFailure("booking_not_found");
    throw new PaymentError(`checkout_context: ${error.message}`);
  }
  const ctx = CheckoutContextSchema.parse(data);
  const { booking } = ctx;
  if (booking.status === "confirmed") return paymentFailure("already_confirmed");
  if (booking.status !== "pending_payment" || !booking.expiresAt) {
    return paymentFailure("hold_expired");
  }

  if (ctx.openSession) {
    const remaining = Date.parse(ctx.openSession.expiresAt) - opts.nowMs;
    if (ctx.openSession.url && remaining > REUSE_MIN_REMAINING_MS) {
      return {
        ok: true,
        value: {
          url: ctx.openSession.url,
          sessionId: ctx.openSession.id,
          expiresAt: ctx.openSession.expiresAt,
          reused: true,
        },
      };
    }
    // Its session is about to expire, and a new one would outlast the hold.
    return paymentFailure("hold_ending");
  }

  const expiresAt = checkoutSessionExpiry(opts.nowMs, ctx.sessionMinutes);
  let holdExpiresMs = Date.parse(booking.expiresAt);
  if (ctx.auctionId) {
    // Auction offers: starting payment extends the offer and hold to this session's end.
    const started = await db.rpc("auction_start_payment", {
      target: booking.id,
      renter: renterId,
      p_session_expires_at: new Date(expiresAt * 1000).toISOString(),
    });
    if (started.error) {
      const code = started.error.message.trim();
      if (code === "offer_expired" || code === "no_offer") return paymentFailure("hold_expired");
      if (code === "hold_ending") return paymentFailure("hold_ending");
      if (code === "unpaid_balance") return paymentFailure("unpaid_balance");
      throw new PaymentError(`auction_start_payment: ${started.error.message}`);
    }
    holdExpiresMs = Date.parse((started.data as { expiresAt: string }).expiresAt);
  }
  if (expiresAt * 1000 > holdExpiresMs) return paymentFailure("hold_ending");

  let customerId = ctx.customerId;
  if (!customerId) {
    const customer = await stripe.customers.create(
      { ...(ctx.renterEmail ? { email: ctx.renterEmail } : {}), metadata: { user_id: renterId } },
      { idempotencyKey: `customer:${renterId}` },
    );
    customerId = customer.id;
    await rpc(db, "save_payment_customer", { renter: renterId, customer_id: customerId });
  }

  const params = buildCheckoutSessionParams(
    { ...ctx, customerId },
    { siteUrl: opts.siteUrl, expiresAt, paymentMethodConfig: opts.paymentMethodConfig },
  );
  const session = await stripe.checkout.sessions.create(params, {
    idempotencyKey: `checkout:${booking.id}:${ctx.attempt}:${expiresAt}`,
  });
  if (!session.url || session.amount_total !== booking.amounts.totalCents) {
    await stripe.checkout.sessions.expire(session.id).catch(() => undefined);
    throw new PaymentError(
      `session ${session.id} amount ${session.amount_total} != snapshot ${booking.amounts.totalCents}`,
    );
  }
  // Fail closed if the account's payment method settings allow anything but cards.
  if (!offersOnlyCards(session.payment_method_types)) {
    await stripe.checkout.sessions.expire(session.id).catch(() => undefined);
    throw new PaymentError(
      `session ${session.id} offers ${session.payment_method_types?.join(",")}; set a card-only STRIPE_PAYMENT_METHOD_CONFIG`,
    );
  }

  const recorded = await db.rpc("record_checkout_session", {
    target: booking.id,
    renter: renterId,
    p_session_id: session.id,
    p_url: session.url,
    p_expires_at: new Date(session.expires_at * 1000).toISOString(),
    p_attempt: ctx.attempt,
    p_amount_cents: session.amount_total,
  });
  if (recorded.error) {
    // e.g. a parallel request recorded another open session first: don't leave this one payable.
    await stripe.checkout.sessions.expire(session.id).catch(() => undefined);
    throw new PaymentError(`record_checkout_session: ${recorded.error.message}`);
  }
  return {
    ok: true,
    value: {
      url: session.url,
      sessionId: session.id,
      expiresAt: new Date(session.expires_at * 1000).toISOString(),
      reused: false,
    },
  };
}
