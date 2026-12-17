import "server-only";
import type Stripe from "stripe";
import { deliverPendingEmails } from "@/lib/notifications/email";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError } from "./checkout";
import { feeOfCharge } from "./fees";
import {
  MoneyEventOutcomeSchema,
  PaymentOutcomeSchema,
  ReconcileCandidatesSchema,
  type MoneyEventOutcome,
  type PaymentOutcome,
} from "./schema";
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

/** Phase 9a/9c: transfers, charge fees, refunds and fee charges (apply_stripe_money_event). */
const MONEY_EVENTS = new Set([
  "transfer.created",
  "transfer.updated",
  "transfer.reversed",
  "charge.succeeded",
  "charge.updated",
  "charge.captured",
  "charge.refunded",
  // Phase 9c: an off-session fee charge the renter confirmed, or a hold capture.
  "payment_intent.succeeded",
  "refund.created",
  "refund.updated",
  "refund.failed",
  // Phase 9d: chargebacks.
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
]);

/** Phase 9d: a renter paying an unpaid balance (Checkout metadata kind=balance). */
export const isBalanceCheckout = (event: Stripe.Event) =>
  (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
  (event.data.object as Stripe.Checkout.Session).metadata?.kind === "balance";

/** A renter paying for a booking extension (Checkout metadata kind=extension). */
export const isExtensionCheckout = (event: Stripe.Event) =>
  (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
  (event.data.object as Stripe.Checkout.Session).metadata?.kind === "extension";

/** Cumulative money the bank took and gave back for a dispute (its balance transactions). */
export function disputeFunds(d: Pick<Stripe.Dispute, "balance_transactions">): { withdrawn: number; reinstated: number } {
  let withdrawn = 0;
  let reinstated = 0;
  for (const bt of d.balance_transactions ?? []) {
    if (bt.net < 0) withdrawn += -bt.net;
    else reinstated += bt.net;
  }
  return { withdrawn, reinstated };
}

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));

const cardLast4 = (source: {
  payment_method_details?: { card?: { last4?: string | null } | null } | null;
  latest_charge?: unknown;
}) => {
  const details = source.payment_method_details?.card?.last4 ?? null;
  if (details && /^\d{4}$/.test(details)) return details;
  const charge = source.latest_charge;
  if (charge && typeof charge === "object" && "payment_method_details" in charge) {
    const nested = (charge as { payment_method_details?: { card?: { last4?: string | null } } })
      .payment_method_details?.card?.last4;
    return nested && /^\d{4}$/.test(nested) ? nested : null;
  }
  return null;
};

/** The fields apply_stripe_money_event reads (charges get their fee from the balance transaction). */
export async function moneyEventObject(event: Stripe.Event, stripe: Stripe): Promise<Record<string, unknown>> {
  if (event.type.startsWith("charge.dispute.")) {
    const d = event.data.object as Stripe.Dispute;
    const funds = disputeFunds(d);
    const due = d.evidence_details?.due_by;
    return {
      id: d.id,
      charge: idOf(d.charge),
      payment_intent: idOf(d.payment_intent),
      amount: d.amount,
      reason: d.reason,
      status: d.status,
      evidence_due_by: due ? new Date(due * 1000).toISOString() : null,
      withdrawn_cents: funds.withdrawn,
      reinstated_cents: funds.reinstated,
    };
  }
  if (event.type.startsWith("checkout.session.")) {
    const s = event.data.object as Stripe.Checkout.Session;
    const piId = paymentIntentId(s);
    let chargeId: string | null = null;
    let fee: number | null = null;
    let last4: string | null = null;
    if (piId) {
      try {
        const pi = await stripe.paymentIntents.retrieve(piId, { expand: ["latest_charge.balance_transaction"] });
        const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
        chargeId = idOf(pi.latest_charge);
        last4 = cardLast4(pi);
        if (charge?.balance_transaction) fee = (await feeOfCharge(stripe, charge)).feeCents;
      } catch {
        // charge.succeeded fills in the charge and fee later
      }
    }
    return {
      id: s.id,
      metadata: s.metadata ?? {},
      payment_intent: piId,
      amount_total: s.amount_total,
      payment_status: s.payment_status,
      charge_id: chargeId,
      fee_cents: fee,
      card_last4: last4,
    };
  }
  if (event.type.startsWith("transfer.")) {
    const tr = event.data.object as Stripe.Transfer;
    return { id: tr.id, amount: tr.amount, amount_reversed: tr.amount_reversed, metadata: tr.metadata ?? {} };
  }
  if (event.type === "payment_intent.succeeded") {
    const pi = event.data.object as Stripe.PaymentIntent;
    return {
      id: pi.id,
      latest_charge: idOf(pi.latest_charge),
      amount_received: pi.amount_received,
      card_last4: cardLast4(pi),
      metadata: pi.metadata ?? {},
    };
  }
  if (event.type.startsWith("refund.")) {
    const r = event.data.object as Stripe.Refund;
    return {
      id: r.id,
      amount: r.amount,
      status: r.status,
      payment_intent: idOf(r.payment_intent),
      charge: idOf(r.charge),
      metadata: r.metadata ?? {},
    };
  }
  const ch = event.data.object as Stripe.Charge;
  const base = {
    id: ch.id,
    payment_intent: idOf(ch.payment_intent),
    amount: ch.amount,
    amount_refunded: ch.amount_refunded,
    card_last4: cardLast4(ch),
  };
  if (event.type === "charge.refunded") return base;
  return { ...base, fee_cents: ch.balance_transaction ? (await feeOfCharge(stripe, ch)).feeCents : null };
}

async function handleMoneyEvent(event: Stripe.Event, deps: PaymentDeps): Promise<MoneyEventOutcome> {
  const { data, error } = await deps.db.rpc("apply_stripe_money_event", {
    p_event_id: event.id,
    p_type: event.type,
    p_created: new Date(event.created * 1000).toISOString(),
    p_object: await moneyEventObject(event, deps.stripe),
  });
  if (error) throw new PaymentError(`apply_stripe_money_event: ${error.message}`);
  const result = MoneyEventOutcomeSchema.parse(data);
  if (
    result.outcome === "refunded_duplicate" &&
    result.bookingId &&
    result.paymentIntentId &&
    result.refundId
  ) {
    await refundPayment(deps, {
      refundId: result.refundId,
      paymentIntentId: result.paymentIntentId,
      bookingId: result.bookingId,
      amountCents: result.amountCents ?? 0,
      stripeKey: result.refundStripeKey,
    });
  }
  return result;
}

async function handleExtensionCheckout(event: Stripe.Event, deps: PaymentDeps): Promise<PaymentOutcome> {
  const { data, error } = await deps.db.rpc("apply_extension_payment", {
    o: await moneyEventObject(event, deps.stripe),
    p_actor: "webhook",
  });
  if (error) throw new PaymentError(`apply_extension_payment: ${error.message}`);
  const result = PaymentOutcomeSchema.parse(data);
  await runSideEffects(result, deps);
  return result;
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
export async function handleStripeEvent(
  event: Stripe.Event,
  deps: PaymentDeps,
): Promise<PaymentOutcome | MoneyEventOutcome> {
  // Queued notification emails from these go out with the next reconciliation run.
  if (isExtensionCheckout(event)) return handleExtensionCheckout(event, deps);
  if (MONEY_EVENTS.has(event.type) || isBalanceCheckout(event)) return handleMoneyEvent(event, deps);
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
    if (result.outcome === "refund_required" && result.paymentIntentId && result.bookingId && result.refundId) {
      await refundPayment(deps, {
        refundId: result.refundId,
        paymentIntentId: result.paymentIntentId,
        bookingId: result.bookingId,
        amountCents: result.amountCents ?? 0,
        stripeKey: result.refundStripeKey,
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
 * Sends one queued refund (payment_refunds row) for its amount. A payment can have several
 * refunds (one per reason), so the Stripe idempotency key is the row: `refund:<row id>`. Rows
 * queued before the 9a migration keep their original key, `refund:<payment intent>` (`stripeKey`).
 * The row id is also in the refund's metadata so refund.* events find it. Idempotent.
 */
export const refundKey = (refundId: string) => `refund:${refundId}`;

export async function refundPayment(
  deps: PaymentDeps,
  r: { refundId: string; paymentIntentId: string; bookingId: string; amountCents: number; stripeKey?: string | null },
): Promise<boolean> {
  try {
    const refund = await deps.stripe.refunds.create(
      {
        payment_intent: r.paymentIntentId,
        ...(r.amountCents > 0 ? { amount: r.amountCents } : {}),
        reason: "requested_by_customer",
        metadata: { booking_id: r.bookingId, payment_refund_id: r.refundId },
      },
      { idempotencyKey: r.stripeKey || refundKey(r.refundId) },
    );
    const ok = refund.status !== "failed" && refund.status !== "canceled";
    await deps.db.rpc("record_refund_result_by_id", {
      p_refund: r.refundId,
      p_refund_id: refund.id,
      p_ok: ok,
      p_error: ok ? null : `refund ${refund.status}`,
    });
    console.info("[payments] refund", { bookingId: r.bookingId, refundId: refund.id, ok });
    return ok;
  } catch (err) {
    const already = stripeCode(err) === "charge_already_refunded";
    await deps.db.rpc("record_refund_result_by_id", {
      p_refund: r.refundId,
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

const EVIDENCE_LABEL: Record<string, string> = {
  pin: "Pickup PIN confirmation: the owner confirmed handover with the renter's one-time PIN.",
  receipt: "Receipt and terms the customer accepted at checkout.",
  msgs: "Messages between renter and owner are on file.",
  photos: "Pickup and return condition photos are on file.",
};

/**
 * Saves chargeback responses recorded by Finance (staff_finance_chargeback_respond) into the Stripe
 * dispute as a DRAFT (submit: false). Submitting is final in Stripe, so Finance attaches the photos and
 * receipts and presses Submit in the Stripe dashboard; the dispute webhook then moves it to under
 * review. A failure is recorded and retried by the next run (5 tries). Returns how many failed.
 */
export async function sendDisputeResponses(deps: PaymentDeps): Promise<number> {
  const { data, error } = await deps.db.rpc("payment_dispute_responses_due", { p_limit: 20 });
  if (error || !Array.isArray(data)) return 0;
  let failed = 0;
  for (const d of data as Array<{ id: string; summary: string; evidence: string[]; bookingCode: string | null }>) {
    const text = [d.summary, "", ...(d.evidence ?? []).map((k) => EVIDENCE_LABEL[k]).filter(Boolean)].join("\n");
    try {
      await deps.stripe.disputes.update(d.id, { evidence: { uncategorized_text: text.slice(0, 20000) }, submit: false });
      await deps.db.rpc("record_dispute_response_result", { p_dispute: d.id, p_ok: true, p_error: null });
    } catch (err) {
      failed += 1;
      await deps.db.rpc("record_dispute_response_result", {
        p_dispute: d.id, p_ok: false, p_error: err instanceof Error ? err.message : String(err),
      });
      console.error("[payments] dispute response failed", { dispute: d.id, err });
    }
  }
  return failed;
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
    summary.errors += await sendDisputeResponses(deps);
  } catch (err) {
    summary.errors += 1;
    console.error("[reconcile] dispute responses failed", { err });
  }
  try {
    summary.emails = await deliverPendingEmails(deps.db, { siteUrl: deps.siteUrl });
  } catch (err) {
    summary.errors += 1;
    console.error("[reconcile] emails failed", { err });
  }
  return summary;
}
