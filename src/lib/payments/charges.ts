import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError } from "./checkout";
import { feeOfCharge } from "./fees";
import { errorIntent, savedPaymentMethod } from "./holds";

/**
 * Phase 9c: collecting late fees and damage. The database decides amounts, which hold to capture
 * and how much, what is left for the saved card, and the idempotency keys (claim_hold_captures,
 * claim_offsession_charges). This module talks to Stripe and reports back
 * (record_hold_capture_result, record_offsession_result).
 */
export type ChargeDeps = { db: RpcClient; stripe: Stripe };

export const CaptureClaimSchema = z.object({
  holdId: z.uuid(),
  bookingId: z.uuid(),
  paymentIntentId: z.string().min(1),
  amountCents: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
});
export type CaptureClaim = z.infer<typeof CaptureClaimSchema>;

export const OffSessionClaimSchema = z.object({
  chargeId: z.uuid(),
  bookingId: z.uuid(),
  kind: z.enum(["late_fee", "damage"]),
  amountCents: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
  customerId: z.string().nullable(),
  checkoutPaymentIntentId: z.string().nullable(),
});
export type OffSessionClaim = z.infer<typeof OffSessionClaimSchema>;

const OutcomeSchema = z.object({ outcome: z.string() }).loose();

async function rpc<T>(db: RpcClient, fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new PaymentError(`${fn}: ${error.message}`);
  return schema.parse(data);
}

const latestCharge = (pi: Stripe.PaymentIntent): Stripe.Charge | null =>
  typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
const latestChargeId = (pi: Stripe.PaymentIntent): string | null =>
  typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null);

async function chargeFee(deps: ChargeDeps, pi: Stripe.PaymentIntent): Promise<number | null> {
  const charge = latestCharge(pi);
  if (!charge) return null;
  try {
    return (await feeOfCharge(deps.stripe, charge)).feeCents;
  } catch {
    return null; // charge.* webhook or reconciliation fills it in
  }
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const errCode = (err: unknown) =>
  typeof err === "object" && err !== null && "code" in err ? String((err as { code: unknown }).code) : "";

/** Captures `amountCents` of a hold once (the rest of the authorization is released by Stripe). */
export async function captureHold(deps: ChargeDeps, claim: CaptureClaim): Promise<string> {
  let intent: Stripe.PaymentIntent | null = null;
  let error: string | null = null;
  try {
    intent = await deps.stripe.paymentIntents.capture(
      claim.paymentIntentId,
      { amount_to_capture: claim.amountCents, expand: ["latest_charge.balance_transaction"] },
      { idempotencyKey: claim.idempotencyKey },
    );
  } catch (err) {
    error = errText(err);
    if (errCode(err) === "payment_intent_unexpected_state") {
      // Captured earlier (e.g. a lost response): read its real state.
      const pi = await deps.stripe.paymentIntents.retrieve(claim.paymentIntentId, {
        expand: ["latest_charge.balance_transaction"],
      });
      if (pi.status === "succeeded") intent = pi;
    }
  }
  const ok = intent?.status === "succeeded";
  const result = await rpc(
    deps.db,
    "record_hold_capture_result",
    {
      p_hold: claim.holdId,
      p_ok: ok,
      p_charge_id: ok && intent ? latestChargeId(intent) : null,
      p_fee_cents: ok && intent ? await chargeFee(deps, intent) : null,
      p_amount_cents: ok && intent ? intent.amount_received : null,
      p_error: ok ? null : (error ?? `capture ${intent?.status ?? "failed"}`),
    },
    OutcomeSchema,
  );
  console.info("[charges] capture", { bookingId: claim.bookingId, outcome: result.outcome });
  return result.outcome;
}

export type OffSessionStatus = "succeeded" | "requires_action" | "failed";

/** Maps a PaymentIntent (or the card error) to what we record. */
export function offSessionStatusOf(pi: Pick<Stripe.PaymentIntent, "status"> | null, code = ""): OffSessionStatus {
  if (pi?.status === "succeeded") return "succeeded";
  if (code === "authentication_required" || pi?.status === "requires_action") return "requires_action";
  return "failed";
}

/** Charges the saved card off-session for what the hold didn't cover. */
export async function chargeOffSession(deps: ChargeDeps, claim: OffSessionClaim): Promise<string> {
  let intent: Stripe.PaymentIntent | null = null;
  let error: string | null = null;
  let code = "";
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
          confirm: true,
          off_session: true,
          metadata: { booking_id: claim.bookingId, booking_charge_id: claim.chargeId, kind: claim.kind },
          transfer_group: `booking_${claim.bookingId}`,
          expand: ["latest_charge.balance_transaction"],
        },
        { idempotencyKey: claim.idempotencyKey },
      );
    }
  } catch (err) {
    intent = errorIntent(err);
    error = errText(err);
    code = errCode(err);
  }
  const status = offSessionStatusOf(intent, code);
  const result = await rpc(
    deps.db,
    "record_offsession_result",
    {
      p_charge: claim.chargeId,
      p_status: status,
      p_payment_intent: intent?.id ?? null,
      p_charge_id: status === "succeeded" && intent ? latestChargeId(intent) : null,
      p_fee_cents: status === "succeeded" && intent ? await chargeFee(deps, intent) : null,
      p_error: status === "succeeded" ? null : (error ?? code ?? null),
    },
    OutcomeSchema,
  );
  console.info("[charges] off-session", { bookingId: claim.bookingId, kind: claim.kind, outcome: result.outcome });
  return result.outcome;
}

export type ChargesRunSummary = {
  claimsExpired: number;
  captured: number;
  charged: number;
  needsAction: number;
  movedToBalance: number;
  errors: number;
};

const ExpiredActionSchema = z.object({ chargeId: z.uuid(), bookingId: z.uuid(), paymentIntentId: z.string().nullable() });

/**
 * Phase 9d: charges still waiting on the bank past fee_action_hours became unpaid balances in the
 * database; their PaymentIntents are cancelled so a late confirmation can't charge twice (if one
 * slips through, the database applies it to the balance). A failed cancel is logged only.
 */
export async function expireFeeActions(deps: ChargeDeps): Promise<number> {
  const expired = await rpc(deps.db, "expire_fee_actions", { p_limit: 25 }, z.array(ExpiredActionSchema));
  for (const e of expired) {
    if (!e.paymentIntentId) continue;
    await deps.stripe.paymentIntents
      .cancel(e.paymentIntentId, undefined, { idempotencyKey: `fee-cancel:${e.chargeId}` })
      .catch((err: unknown) => console.warn("[charges] cancel after deadline failed", { bookingId: e.bookingId, err }));
  }
  return expired.length;
}

/** Cron: expire damage claims and bank waits, capture holds, then charge what is left to the saved cards. */
export async function runCharges(deps: ChargeDeps): Promise<ChargesRunSummary> {
  const summary: ChargesRunSummary = { claimsExpired: 0, captured: 0, charged: 0, needsAction: 0, movedToBalance: 0, errors: 0 };
  summary.claimsExpired = await rpc(deps.db, "expire_damage_claims", { p_limit: 50 }, z.number().int());
  summary.movedToBalance = await expireFeeActions(deps);

  for (const claim of await rpc(deps.db, "claim_hold_captures", { p_limit: 25 }, z.array(CaptureClaimSchema))) {
    try {
      if ((await captureHold(deps, claim)) === "captured") summary.captured += 1;
    } catch (err) {
      summary.errors += 1;
      console.error("[charges] capture failed", { bookingId: claim.bookingId, err });
    }
  }
  for (const claim of await rpc(deps.db, "claim_offsession_charges", { p_limit: 25 }, z.array(OffSessionClaimSchema))) {
    try {
      const outcome = await chargeOffSession(deps, claim);
      if (outcome === "succeeded") summary.charged += 1;
      if (outcome === "requires_action") summary.needsAction += 1;
      if (outcome === "moved_to_balance") summary.movedToBalance += 1;
    } catch (err) {
      summary.errors += 1;
      console.error("[charges] off-session failed", { bookingId: claim.bookingId, err });
    }
  }
  return summary;
}

/** Renter's confirmation page for a fee charge: the client secret while the bank wants it confirmed. */
export const ChargeActionContextSchema = z.object({
  bookingId: z.uuid(),
  chargeId: z.uuid(),
  kind: z.enum(["late_fee", "damage"]),
  status: z.string(),
  amountCents: z.number().int(),
  paymentIntentId: z.string().nullable(),
});

export async function chargeAction(deps: ChargeDeps, bookingId: string, chargeId: string, renterId: string) {
  const { data, error } = await deps.db.rpc("charge_action_context", {
    target: bookingId,
    p_charge: chargeId,
    renter: renterId,
  });
  if (error) throw new PaymentError(`charge_action_context: ${error.message}`);
  if (data == null) return null;
  const ctx = ChargeActionContextSchema.parse(data);
  let clientSecret: string | null = null;
  if (ctx.paymentIntentId) {
    const pi = await deps.stripe.paymentIntents.retrieve(ctx.paymentIntentId);
    clientSecret = pi.client_secret;
  }
  return { kind: ctx.kind, status: ctx.status, amountCents: ctx.amountCents, clientSecret };
}

export type BankConfirmation = { done: true } | { done: false; redirectUrl: string } | { done: false; redirectUrl: null };

/**
 * Starts the bank's confirmation (3-D Secure) for a hold or fee PaymentIntent without Stripe.js:
 * confirms on-session with a return_url so Stripe returns a hosted redirect page. When the renter
 * comes back, the webhook (payment_intent.* ) records the result; the page polls its state.
 */
export async function startBankConfirmation(
  stripe: Stripe,
  paymentIntentId: string,
  returnUrl: string,
): Promise<BankConfirmation> {
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (pi.status === "succeeded" || pi.status === "requires_capture") return { done: true };
  const methodId = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));
  const paymentMethod = methodId(pi.payment_method) ?? methodId(pi.last_payment_error?.payment_method);
  const confirmed = await stripe.paymentIntents.confirm(paymentIntentId, {
    return_url: returnUrl,
    use_stripe_sdk: false,
    ...(paymentMethod ? { payment_method: paymentMethod } : {}),
  });
  if (confirmed.status === "succeeded" || confirmed.status === "requires_capture") return { done: true };
  return { done: false, redirectUrl: confirmed.next_action?.redirect_to_url?.url ?? null };
}
