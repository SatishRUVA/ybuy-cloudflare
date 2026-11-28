import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError } from "./checkout";

/**
 * Deposit holds (Phase 8a). The database decides which bookings need a hold, when, how much and
 * with which idempotency key (hold_candidates / hold_renewal_candidates); this module only talks
 * to Stripe and reports results back (record_hold_result, record_hold_released).
 *
 * A hold is a manual-capture, off-session PaymentIntent on the card saved at checkout, with
 * extended authorization when the card network allows it.
 */
export type HoldDeps = { db: RpcClient; stripe: Stripe };

export const HoldClaimSchema = z.object({
  holdId: z.uuid(),
  bookingId: z.uuid(),
  kind: z.enum(["initial", "renewal"]),
  amountCents: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
  customerId: z.string().nullable(),
  checkoutPaymentIntentId: z.string().nullable(),
});
export type HoldClaim = z.infer<typeof HoldClaimSchema>;

export const HoldResultSchema = z.object({
  outcome: z.string(),
  bookingId: z.uuid().optional(),
  cancelPaymentIntentId: z.string().nullable().optional(),
});

const ReleaseSchema = z.object({ holdId: z.uuid(), bookingId: z.uuid(), paymentIntentId: z.string() });

export type HoldStatus = "authorized" | "requires_action" | "failed";

/** Maps a PaymentIntent to the hold status we record. */
export function holdStatusOf(pi: Pick<Stripe.PaymentIntent, "status">): HoldStatus {
  if (pi.status === "requires_capture") return "authorized";
  if (
    pi.status === "requires_action" ||
    pi.status === "requires_payment_method" ||
    pi.status === "requires_confirmation"
  ) {
    return "requires_action";
  }
  return "failed";
}

/** capture_before and whether extended authorization was granted, from the latest charge. */
export function authorizationOf(pi: Stripe.PaymentIntent): { captureBefore: string | null; extended: boolean } {
  const charge = typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
  const card = charge?.payment_method_details?.card;
  const before = card?.capture_before ?? null;
  return {
    captureBefore: before ? new Date(before * 1000).toISOString() : null,
    extended: card?.extended_authorization?.status === "enabled",
  };
}

async function rpc<T>(db: RpcClient, fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new PaymentError(`${fn}: ${error.message}`);
  return schema.parse(data);
}

export const errorIntent = (err: unknown): Stripe.PaymentIntent | null => {
  if (typeof err !== "object" || err === null) return null;
  const raw = (err as { raw?: { payment_intent?: Stripe.PaymentIntent } }).raw;
  return raw?.payment_intent ?? (err as { payment_intent?: Stripe.PaymentIntent }).payment_intent ?? null;
};

/** The card saved at checkout (the checkout PaymentIntent's payment method). */
export async function savedPaymentMethod(
  deps: Pick<HoldDeps, "stripe">,
  claim: { checkoutPaymentIntentId: string | null },
): Promise<string | null> {
  if (!claim.checkoutPaymentIntentId) return null;
  const pi = await deps.stripe.paymentIntents.retrieve(claim.checkoutPaymentIntentId);
  return typeof pi.payment_method === "string" ? pi.payment_method : (pi.payment_method?.id ?? null);
}

async function cancelIntent(deps: HoldDeps, paymentIntentId: string): Promise<boolean> {
  try {
    await deps.stripe.paymentIntents.cancel(paymentIntentId, undefined, {
      idempotencyKey: `hold-cancel:${paymentIntentId}`,
    });
    return true;
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
    // Already cancelled or captured elsewhere: nothing left to release.
    if (code === "payment_intent_unexpected_state") return true;
    console.error("[holds] cancel failed", { paymentIntentId, err });
    return false;
  }
}

/** Places one claimed hold at Stripe and records the result. Returns the recorded outcome. */
export async function placeHold(deps: HoldDeps, claim: HoldClaim): Promise<string> {
  let intent: Stripe.PaymentIntent | null = null;
  let error: string | null = null;
  try {
    const paymentMethod = claim.customerId ? await savedPaymentMethod(deps, claim) : null;
    if (!claim.customerId || !paymentMethod) {
      error = "no_saved_card";
    } else {
      intent = await deps.stripe.paymentIntents.create(
        {
          amount: claim.amountCents,
          currency: "usd",
          customer: claim.customerId,
          payment_method: paymentMethod,
          capture_method: "manual",
          confirm: true,
          off_session: true,
          payment_method_options: { card: { request_extended_authorization: "if_available" } },
          metadata: { booking_id: claim.bookingId, hold_id: claim.holdId, kind: claim.kind },
          expand: ["latest_charge"],
        },
        { idempotencyKey: claim.idempotencyKey },
      );
    }
  } catch (err) {
    intent = errorIntent(err);
    error = err instanceof Error ? err.message : String(err);
  }

  const status: HoldStatus = intent ? holdStatusOf(intent) : "failed";
  const auth = intent && status === "authorized" ? authorizationOf(intent) : { captureBefore: null, extended: false };
  const result = await rpc(
    deps.db,
    "record_hold_result",
    {
      p_hold: claim.holdId,
      p_payment_intent: intent?.id ?? null,
      p_status: status,
      p_capture_before: auth.captureBefore,
      p_extended: auth.extended,
      p_error: status === "authorized" ? null : error,
    },
    HoldResultSchema,
  );
  if (result.cancelPaymentIntentId) await cancelIntent(deps, result.cancelPaymentIntentId);
  console.info("[holds] placed", { bookingId: claim.bookingId, kind: claim.kind, outcome: result.outcome });
  return result.outcome;
}

export type HoldRunSummary = {
  placed: number;
  renewed: number;
  released: number;
  reminders: number;
  errors: number;
};

/** Cron: new holds, renewals, releases, then reminder events. */
export async function runHolds(deps: HoldDeps): Promise<HoldRunSummary> {
  const summary: HoldRunSummary = { placed: 0, renewed: 0, released: 0, reminders: 0, errors: 0 };
  const claims = z.array(HoldClaimSchema);

  for (const [fn, key] of [
    ["hold_candidates", "placed"],
    ["hold_renewal_candidates", "renewed"],
  ] as const) {
    for (const claim of await rpc(deps.db, fn, { p_limit: 25 }, claims)) {
      try {
        if ((await placeHold(deps, claim)) === "authorized") summary[key] += 1;
      } catch (err) {
        summary.errors += 1;
        console.error("[holds] place failed", { bookingId: claim.bookingId, err });
      }
    }
  }

  for (const r of await rpc(deps.db, "hold_release_candidates", { p_limit: 50 }, z.array(ReleaseSchema))) {
    const ok = await cancelIntent(deps, r.paymentIntentId);
    await deps.db.rpc("record_hold_released", { p_hold: r.holdId, p_ok: ok, p_error: ok ? null : "cancel_failed" });
    if (ok) summary.released += 1;
    else summary.errors += 1;
  }

  const reminders = await rpc(deps.db, "hold_reminder_candidates", {}, z.array(z.unknown()));
  summary.reminders = reminders.length;
  return summary;
}

/** Renter's hold page: client secret of the PaymentIntent the bank wants confirmed. */
export const HoldActionContextSchema = z.object({
  bookingId: z.uuid(),
  bookingStatus: z.string(),
  holdStatus: z.string().nullable(),
  amountCents: z.number().int().nullable(),
  actionDeadline: z.string().nullable(),
  paymentIntentId: z.string().nullable(),
});

export async function holdAction(deps: HoldDeps, bookingId: string, renterId: string) {
  const { data, error } = await deps.db.rpc("hold_action_context", { target: bookingId, renter: renterId });
  if (error) throw new PaymentError(`hold_action_context: ${error.message}`);
  if (data == null) return null;
  const ctx = HoldActionContextSchema.parse(data);
  let clientSecret: string | null = null;
  if (ctx.paymentIntentId) {
    const pi = await deps.stripe.paymentIntents.retrieve(ctx.paymentIntentId);
    clientSecret = pi.client_secret;
  }
  return {
    status: ctx.holdStatus,
    bookingStatus: ctx.bookingStatus,
    amountCents: ctx.amountCents,
    actionDeadline: ctx.actionDeadline,
    clientSecret,
  };
}

export { cancelIntent as cancelHoldIntent };
