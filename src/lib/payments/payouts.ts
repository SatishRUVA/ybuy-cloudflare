import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError } from "./checkout";
import { paymentIntentFee, chargeStripeFee } from "./fees";
import { TransferItemSchema, findOrResendTransfer, sendTransfer, type TransferItem, type TransferOutcome } from "./transfers";

export type PayoutDeps = { db: RpcClient; stripe: Stripe; now?: () => number };

const CandidatesSchema = z.object({
  pendingTransfers: z.array(TransferItemSchema.extend({ amountCents: z.number().int().min(0) })),
  missingFees: z.array(
    z.object({ bookingId: z.uuid(), paymentIntentId: z.string(), chargeId: z.string().nullable() }),
  ),
  moneyCheckFailures: z.array(z.uuid()),
});

export type PayoutSummary = {
  sent: number;
  retry: number;
  failed: number;
  deferred: number;
  reconciled: number;
  fees: number;
  checkFailures: number;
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
 * backfills charge ids and Stripe fees. Transfer reversals join in 9b.
 */
export async function runPayouts(deps: PayoutDeps): Promise<PayoutSummary> {
  const s: PayoutSummary = { sent: 0, retry: 0, failed: 0, deferred: 0, reconciled: 0, fees: 0, checkFailures: 0, errors: 0 };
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
  return s;
}
