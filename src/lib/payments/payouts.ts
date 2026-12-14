import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError } from "./checkout";
import { paymentIntentFee, chargeStripeFee } from "./fees";
import {
  ReversalItemSchema,
  TransferItemSchema,
  findOrResendTransfer,
  sendReversal,
  sendTransfer,
  type TransferItem,
  type TransferOutcome,
} from "./transfers";

export type PayoutDeps = { db: RpcClient; stripe: Stripe; now?: () => number };

const CandidatesSchema = z.object({
  pendingTransfers: z.array(TransferItemSchema.extend({ amountCents: z.number().int().min(0) })),
  missingFees: z.array(
    z.object({ bookingId: z.uuid(), paymentIntentId: z.string(), chargeId: z.string().nullable() }),
  ),
  extensionsMissingCharge: z.array(
    z.object({ extensionId: z.uuid(), bookingId: z.uuid(), paymentIntentId: z.string() }),
  ).default([]),
  moneyCheckFailures: z.array(z.uuid()),
});

export type PayoutSummary = {
  sent: number;
  retry: number;
  failed: number;
  deferred: number;
  reconciled: number;
  fees: number;
  extensionCharges: number;
  checkFailures: number;
  reversed: number;
  errors: number;
};

async function rpc(db: RpcClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new PaymentError(`${fn}: ${error.message}`);
  return data;
}

/** Records a Stripe answer. "unknown" leaves the row pending for reconciliation. */
async function record(db: RpcClient, item: TransferItem, out: TransferOutcome, s: PayoutSummary) {
  if (out.status === "unknown") {
    s.deferred += 1;
    console.warn("[payouts] no answer from Stripe; left pending", { id: item.id, error: out.error });
    return;
  }
  const ok = out.status === "sent";
  const res = (await rpc(db, "record_transfer_result", {
    p_id: item.id,
    p_transfer_id: ok ? out.transferId : null,
    p_ok: ok,
    p_error: ok ? null : out.error,
    p_retryable: out.status !== "fatal",
  })) as { outcome?: string } | null;
  if (ok) s.sent += 1;
  else if (res?.outcome === "retry") s.retry += 1;
  else s.failed += 1;
  if (!ok) console.error("[payouts] transfer refused", { id: item.id, status: out.status, error: out.error });
}

/**
 * Payout cron: sends due transfers, reconciles pending ones with no recorded answer, and
 * backfills charge ids and Stripe fees, and sends queued transfer reversals (9b).
 */
export async function runPayouts(deps: PayoutDeps): Promise<PayoutSummary> {
  const s: PayoutSummary = {
    sent: 0,
    retry: 0,
    failed: 0,
    deferred: 0,
    reconciled: 0,
    fees: 0,
    extensionCharges: 0,
    checkFailures: 0,
    reversed: 0,
    errors: 0,
  };
  const now = deps.now ?? Date.now;

  const due = z.array(TransferItemSchema).parse(await rpc(deps.db, "claim_due_transfers", { p_limit: 25 }));
  for (const item of due) {
    try {
      await record(deps.db, item, await sendTransfer(deps.stripe, item), s);
    } catch (err) {
      s.errors += 1;
      console.error("[payouts] send failed", { id: item.id, err });
    }
  }

  // Reversals: a row left "sending" without an answer is claimed again later with the same key.
  const reversals = z.array(ReversalItemSchema).parse(await rpc(deps.db, "claim_due_reversals", { p_limit: 25 }));
  for (const r of reversals) {
    try {
      const out = await sendReversal(deps.stripe, r);
      if (out.status === "unknown") {
        s.deferred += 1;
        continue;
      }
      await rpc(deps.db, "record_reversal_result", {
        p_id: r.id,
        p_reversal_id: out.status === "sent" ? out.reversalId : null,
        p_ok: out.status === "sent",
        p_error: out.status === "sent" ? null : out.error,
        p_amount_reversed: out.status === "sent" ? out.amountReversed : null,
      });
      if (out.status === "sent") s.reversed += 1;
      else console.error("[payouts] reversal refused", { id: r.id, error: out.error });
    } catch (err) {
      s.errors += 1;
      console.error("[payouts] reversal failed", { id: r.id, err });
    }
  }

  const c = CandidatesSchema.parse(await rpc(deps.db, "payout_reconcile_candidates", { p_limit: 50 }));
  s.checkFailures = c.moneyCheckFailures.length;
  if (s.checkFailures) console.error("[payouts] money check failed", { bookings: c.moneyCheckFailures });

  for (const p of c.pendingTransfers) {
    try {
      if (p.amountCents <= 0) continue;
      await record(deps.db, p, await findOrResendTransfer(deps.stripe, p, now()), s);
      s.reconciled += 1;
    } catch (err) {
      s.errors += 1;
      console.error("[payouts] reconcile failed", { id: p.id, err });
    }
  }

  for (const f of c.missingFees) {
    try {
      const fee = f.chargeId ? await chargeStripeFee(deps.stripe, f.chargeId) : await paymentIntentFee(deps.stripe, f.paymentIntentId);
      if (!fee) continue;
      await rpc(deps.db, "record_charge_fee", {
        p_payment_intent: f.paymentIntentId,
        p_charge_id: fee.chargeId,
        p_fee_cents: fee.feeCents,
        p_actor: "cron",
      });
      if (fee.feeCents !== null) s.fees += 1;
    } catch (err) {
      s.errors += 1;
      console.error("[payouts] fee backfill failed", { bookingId: f.bookingId, err });
    }
  }
  for (const extension of c.extensionsMissingCharge) {
    try {
      const charge = await paymentIntentFee(deps.stripe, extension.paymentIntentId);
      if (!charge) continue;
      const result = await rpc(deps.db, "record_extra_charge_fee", {
        p_payment_intent: extension.paymentIntentId,
        p_charge_id: charge.chargeId,
        p_fee_cents: charge.feeCents,
        p_actor: "cron",
      }) as { outcome?: string } | null;
      if (result?.outcome === "recorded") {
        s.extensionCharges += 1;
        if (charge.feeCents !== null) s.fees += 1;
      }
    } catch (err) {
      s.errors += 1;
      console.error("[payouts] extension charge backfill failed", {
        extensionId: extension.extensionId,
        bookingId: extension.bookingId,
        err,
      });
    }
  }
  return s;
}
