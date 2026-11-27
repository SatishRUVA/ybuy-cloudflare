import "server-only";
import type Stripe from "stripe";
import { z } from "zod";

/**
 * Owner transfers (Phase 9a). The database decides what is due and how much
 * (claim_due_transfers); this module sends one Stripe transfer per owner_transfers row with a
 * stable idempotency key and classifies failures.
 */
export const TransferItemSchema = z.object({
  id: z.uuid(),
  bookingId: z.uuid(),
  kind: z.enum(["rental_share", "late_fee", "damage", "waiver", "balance_paid"]),
  destination: z.string().nullable(),
  amountCents: z.number().int().positive(),
  sourceChargeId: z.string().nullable(),
  transferGroup: z.string(),
  attempt: z.number().int(),
  claimedAt: z.string().nullable().optional(),
});
export type TransferItem = z.infer<typeof TransferItemSchema>;

export const transferKey = (id: string) => `transfer:${id}`;

/**
 * - sent: Stripe accepted the transfer.
 * - unknown: no answer (network, 5xx). The row stays pending; reconciliation asks Stripe again.
 * - retryable / fatal: Stripe refused it; recorded with backoff or as failed.
 */
export type TransferOutcome =
  | { status: "sent"; transferId: string }
  | { status: "unknown" | "retryable" | "fatal"; error: string };

export class SourceShortError extends Error {}

const RETRYABLE_CODES = new Set([
  "balance_insufficient",
  "insufficient_funds",
  "account_invalid",
  "lock_timeout",
  "rate_limit",
  "transfers_not_allowed",
]);

export function classifyTransferError(err: unknown): TransferOutcome {
  const e = (err ?? {}) as { type?: string; code?: string; statusCode?: number; message?: string };
  const error = e.message ?? String(err);
  if (err instanceof SourceShortError) return { status: "retryable", error };
  if (e.type === "StripeConnectionError" || e.type === "StripeAPIError" || (e.statusCode ?? 0) >= 500) {
    return { status: "unknown", error };
  }
  if (e.type === "StripeRateLimitError" || e.statusCode === 429) return { status: "retryable", error };
  if (e.code && RETRYABLE_CODES.has(e.code)) return { status: "retryable", error };
  if (e.type === "StripeInvalidRequestError" || e.type === "StripeIdempotencyError" || e.type === "StripePermissionError") {
    return { status: "fatal", error };
  }
  return { status: "unknown", error };
}

/** Amount still available on a source charge: amount − refunded − already transferred from it. */
export async function sourceRoom(stripe: Stripe, chargeId: string, transferGroup: string, exceptItem?: string) {
  const charge = await stripe.charges.retrieve(chargeId);
  let used = 0;
  for await (const tr of stripe.transfers.list({ transfer_group: transferGroup, limit: 100 })) {
    const src = typeof tr.source_transaction === "string" ? tr.source_transaction : tr.source_transaction?.id;
    if (src === chargeId && tr.metadata?.owner_transfer_id !== exceptItem) used += tr.amount - tr.amount_reversed;
  }
  return charge.amount - charge.amount_refunded - used;
}

function createParams(item: TransferItem): Stripe.TransferCreateParams {
  return {
    amount: item.amountCents,
    currency: "usd",
    destination: item.destination ?? "",
    transfer_group: item.transferGroup,
    ...(item.sourceChargeId ? { source_transaction: item.sourceChargeId } : {}),
    metadata: { owner_transfer_id: item.id, booking_id: item.bookingId, kind: item.kind },
  };
}

/** Sends one transfer. With a source charge, checks the charge still covers it first. */
export async function sendTransfer(stripe: Stripe, item: TransferItem): Promise<TransferOutcome> {
  try {
    if (!item.destination) return { status: "retryable", error: "no connected account" };
    if (item.sourceChargeId) {
      const room = await sourceRoom(stripe, item.sourceChargeId, item.transferGroup, item.id);
      if (item.amountCents > room) throw new SourceShortError(`source charge covers ${room} of ${item.amountCents}`);
    }
    const tr = await stripe.transfers.create(createParams(item), { idempotencyKey: transferKey(item.id) });
    return { status: "sent", transferId: tr.id };
  } catch (err) {
    return classifyTransferError(err);
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A pending row with no recorded answer (crash or timeout). Within 24 h of the claim the same
 * idempotency key returns the original transfer (or sends it if it never reached Stripe); after
 * that the key has expired, so the transfer group is searched by metadata instead.
 */
export async function findOrResendTransfer(
  stripe: Stripe,
  item: TransferItem,
  now = Date.now(),
): Promise<TransferOutcome> {
  const claimed = item.claimedAt ? Date.parse(item.claimedAt) : now;
  if (now - claimed < DAY_MS) return sendTransfer(stripe, item);
  try {
    for await (const tr of stripe.transfers.list({ transfer_group: item.transferGroup, limit: 100 })) {
      if (tr.metadata?.owner_transfer_id === item.id) return { status: "sent", transferId: tr.id };
    }
    return { status: "retryable", error: "not found at Stripe after 24h" };
  } catch (err) {
    return classifyTransferError(err);
  }
}

/** A queued transfer reversal (Phase 9b): an owner-share refund after the share was sent. */
export const ReversalItemSchema = z.object({
  id: z.uuid(),
  transferId: z.string(),
  bookingId: z.uuid(),
  amountCents: z.number().int().positive(),
});
export type ReversalItem = z.infer<typeof ReversalItemSchema>;

export const reversalKey = (id: string) => `reversal:${id}`;

export type ReversalOutcome =
  | { status: "sent"; reversalId: string; amountReversed: number | null }
  | { status: "unknown" | "retryable" | "fatal"; error: string };

/**
 * Reverses part of a sent transfer. The transfer comes back expanded so the database can record
 * its new `amount_reversed` under the same ledger key as the transfer.reversed webhook.
 */
export async function sendReversal(stripe: Stripe, r: ReversalItem): Promise<ReversalOutcome> {
  try {
    const rev = await stripe.transfers.createReversal(
      r.transferId,
      {
        amount: r.amountCents,
        metadata: { transfer_reversal_id: r.id, booking_id: r.bookingId },
        expand: ["transfer"],
      },
      { idempotencyKey: reversalKey(r.id) },
    );
    const tr = rev.transfer;
    return {
      status: "sent",
      reversalId: rev.id,
      amountReversed: tr && typeof tr === "object" ? tr.amount_reversed : null,
    };
  } catch (err) {
    const out = classifyTransferError(err);
    return out.status === "sent" ? { status: "unknown", error: "unexpected" } : out;
  }
}
