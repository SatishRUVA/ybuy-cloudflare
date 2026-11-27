import "server-only";
import type Stripe from "stripe";
import { deliverPendingEmails } from "@/lib/notifications/email";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError } from "./checkout";
import { PaymentOutcomeSchema, ReconcileCandidatesSchema, type PaymentOutcome } from "./schema";
import { stripeCrypto } from "./stripe";

export type PaymentDeps = {
  /** Service-role Supabase client. */
  db: RpcClient;
  stripe: Stripe;
  siteUrl: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Verifies the Stripe-Signature header against the raw body (throws on a bad signature). */
export function verifyStripeEvent(
  stripe: Stripe,
  rawBody: string,
  signature: string,
  secret: string,
): Promise<Stripe.Event> {
  return stripe.webhooks.constructEventAsync(rawBody, signature, secret, undefined, stripeCrypto);
}

const CHECKOUT_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);

const paymentIntentId = (s: Stripe.Checkout.Session) =>
  typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? null);

const bookingIdOf = (s: Stripe.Checkout.Session) => {
  const id = s.metadata?.booking_id ?? s.client_reference_id ?? null;
  return id && UUID_RE.test(id) ? id : null;
};

/** Deposit-hold events (Phase 8a); Checkout PaymentIntents have no hold and are ignored by the DB. */
const HOLD_EVENTS = new Set([
  "payment_intent.amount_capturable_updated",
  "payment_intent.requires_action",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
]);

function holdEventArgs(event: Stripe.Event): Record<string, unknown> {
  const pi = event.data.object as Stripe.PaymentIntent;
  const booking = pi.metadata?.booking_id;
  return {
    p_event_id: event.id,
    p_type: event.type,
    p_created: new Date(event.created * 1000).toISOString(),
    p_session_id: null,
    p_booking: booking && UUID_RE.test(booking) ? booking : null,
    p_payment_intent: pi.id,
    p_amount_cents: pi.amount_capturable ?? 0,
    p_payment_status: pi.status,
    // The webhook payload has no expanded charge; the DB falls back to hold_auth_validity_hours.
    p_capture_before: null,
  };
}

/** apply_stripe_event arguments for the events we act on; null for anything else. */
export function stripeEventArgs(event: Stripe.Event): Record<string, unknown> | null {
  if (HOLD_EVENTS.has(event.type)) return holdEventArgs(event);
  if (!CHECKOUT_EVENTS.has(event.type)) return null;
  const s = event.data.object as Stripe.Checkout.Session;
  return {
    p_event_id: event.id,
    p_type: event.type,
    p_created: new Date(event.created * 1000).toISOString(),
    p_session_id: s.id,
    p_booking: bookingIdOf(s),
    p_payment_intent: paymentIntentId(s),
    p_amount_cents: s.amount_total ?? 0,
    p_payment_status: s.payment_status,
  };
}

async function rpcOutcome(db: RpcClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new PaymentError(`${fn}: ${error.message}`);
  return PaymentOutcomeSchema.parse(data);
}

/**
 * Webhook handler. The DB records the event id and applies it in one transaction
 * (apply_stripe_event), so duplicates are no-ops and the order of delivery doesn't matter.
 * Side effects (refund, emails) run after; anything that fails is retried by reconciliation.
 */
export async function handleStripeEvent(event: Stripe.Event, deps: PaymentDeps): Promise<PaymentOutcome> {
  const args = stripeEventArgs(event);
  if (!args) return { outcome: "ignored" };
  const result = await rpcOutcome(deps.db, "apply_stripe_event", args);
  await runSideEffects(result, deps);
  return result;
}

async function runSideEffects(result: PaymentOutcome, deps: PaymentDeps) {
  try {
    if (result.cancelPaymentIntentId) {
      // A hold that is no longer needed (or was replaced); release cron retries on failure.
      await deps.stripe.paymentIntents
        .cancel(result.cancelPaymentIntentId, undefined, {
          idempotencyKey: `hold-cancel:${result.cancelPaymentIntentId}`,
        })
        .catch((err: unknown) => console.warn("[payments] hold cancel deferred", { err }));
    }
    if (result.outcome === "refund_required" && result.paymentIntentId && result.bookingId) {
      await refundPayment(deps, {
        paymentIntentId: result.paymentIntentId,
        bookingId: result.bookingId,
        amountCents: result.amountCents ?? 0,
      });
    }
    if (result.outcome === "confirmed" || result.outcome === "refund_required") {
      await deliverPendingEmails(deps.db, { siteUrl: deps.siteUrl });
    }
  } catch (err) {
    console.error("[payments] side effect failed; reconciliation will retry", {
      outcome: result.outcome,
      bookingId: result.bookingId,
      err,
    });
  }
}

const stripeCode = (err: unknown) =>
  typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";

/**
 * Sends a queued refund (payment_refunds row) for its amount: the whole payment for a late
 * payment or an owner no-show, part of it for a renter no-show or an owner-missed return.
 * One refund per payment, so the idempotency key is the payment. Idempotent.
 */
export async function refundPayment(
  deps: PaymentDeps,
  r: { paymentIntentId: string; bookingId: string; amountCents: number },
): Promise<boolean> {
  try {
    const refund = await deps.stripe.refunds.create(
      {
        payment_intent: r.paymentIntentId,
        ...(r.amountCents > 0 ? { amount: r.amountCents } : {}),
        reason: "requested_by_customer",
        metadata: { booking_id: r.bookingId },
      },
      { idempotencyKey: `refund:${r.paymentIntentId}` },
    );
    const ok = refund.status !== "failed" && refund.status !== "canceled";
    await deps.db.rpc("record_refund_result", {
      p_payment_intent: r.paymentIntentId,
      p_refund_id: refund.id,
      p_ok: ok,
      p_error: ok ? null : `refund ${refund.status}`,
    });
    console.info("[payments] refund", { bookingId: r.bookingId, refundId: refund.id, ok });
    return ok;
  } catch (err) {
    const already = stripeCode(err) === "charge_already_refunded";
    await deps.db.rpc("record_refund_result", {
      p_payment_intent: r.paymentIntentId,
      p_refund_id: null,
      p_ok: already,
      p_error: already ? null : err instanceof Error ? err.message : String(err),
    });
    if (!already) console.error("[payments] refund failed", { bookingId: r.bookingId, err });
    return already;
  }
}

/** Applies a session's current Stripe state (used when a webhook may have been missed). */
export async function applySessionState(
  deps: PaymentDeps,
  session: Stripe.Checkout.Session,
  bookingId: string,
): Promise<PaymentOutcome> {
  let result: PaymentOutcome = { outcome: "ignored" };
  if (
    session.status === "complete" &&
    (session.payment_status === "paid" || session.payment_status === "no_payment_required")
  ) {
    result = await rpcOutcome(deps.db, "payment_session_completed", {
      p_session_id: session.id,
      p_booking: bookingId,
      p_payment_intent: paymentIntentId(session),
      p_amount_cents: session.amount_total ?? 0,
    });
  } else if (session.status === "expired") {
    result = await rpcOutcome(deps.db, "payment_session_closed", {
      p_session_id: session.id,
      p_booking: bookingId,
      p_reason: "expired",
    });
  }
  await runSideEffects(result, deps);
  return result;
}

/**
 * Expires a booking's open session (booking cancelled or expired). If the renter paid just
 * before, the session is complete instead and the payment is refunded.
 */
export async function expireCheckoutSession(
  deps: PaymentDeps,
  sessionId: string,
  bookingId: string,
): Promise<PaymentOutcome> {
  try {
    const expired = await deps.stripe.checkout.sessions.expire(sessionId);
    return await applySessionState(deps, expired, bookingId);
  } catch (err) {
    // Already complete or expired: read its real state.
    console.info("[payments] expire skipped", { sessionId, code: stripeCode(err) });
    const session = await deps.stripe.checkout.sessions.retrieve(sessionId);
    return applySessionState(deps, session, bookingId);
  }
}

export type ReconcileSummary = {
  checked: number;
  confirmed: number;
  released: number;
  expiredSessions: number;
  refunds: number;
  emails: { sent: number; failed: number; skipped?: string };
  errors: number;
};

/**
 * Reconciliation (cron): fixes missed webhooks for pending_payment bookings, expires sessions of
 * cancelled/expired bookings, retries refunds, and sends queued emails.
 */
export async function reconcilePayments(deps: PaymentDeps): Promise<ReconcileSummary> {
  const { data, error } = await deps.db.rpc("payment_reconcile_candidates", { p_limit: 50 });
  if (error) throw new PaymentError(`payment_reconcile_candidates: ${error.message}`);
  const c = ReconcileCandidatesSchema.parse(data);
  const summary: ReconcileSummary = {
    checked: 0,
    confirmed: 0,
    released: 0,
    expiredSessions: 0,
    refunds: 0,
    emails: { sent: 0, failed: 0 },
    errors: 0,
  };
  const count = (o: PaymentOutcome) => {
    if (o.outcome === "confirmed") summary.confirmed += 1;
    if (o.outcome === "released") summary.released += 1;
  };

  for (const p of c.pending) {
    summary.checked += 1;
    try {
      const session = await deps.stripe.checkout.sessions.retrieve(p.sessionId);
      count(await applySessionState(deps, session, p.bookingId));
    } catch (err) {
      summary.errors += 1;
      console.error("[reconcile] pending failed", { ...p, err });
    }
  }
  for (const s of c.stale) {
    try {
      count(await expireCheckoutSession(deps, s.sessionId, s.bookingId));
      summary.expiredSessions += 1;
    } catch (err) {
      summary.errors += 1;
      console.error("[reconcile] expire failed", { ...s, err });
    }
  }
  for (const r of c.refunds) {
    if (await refundPayment(deps, r)) summary.refunds += 1;
    else summary.errors += 1;
  }
  try {
    summary.emails = await deliverPendingEmails(deps.db, { siteUrl: deps.siteUrl });
  } catch (err) {
    summary.errors += 1;
    console.error("[reconcile] emails failed", { err });
  }
  return summary;
}
