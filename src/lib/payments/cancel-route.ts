import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { CancelBodySchema, CancelResultSchema, mapCancelError } from "@/lib/payments/cancellations";
import { refundPayment } from "@/lib/payments/events";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
export const cancelJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Reader = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

/**
 * Cancels a paid booking as the signed-in party (booking_cancel_paid re-checks the tier under a
 * lock) and sends the queued refund right away. If Stripe can't be reached, reconciliation
 * retries the refund with the same key.
 */
export async function cancelPaid(
  request: Request,
  reader: Reader,
  bookingId: string,
  body: unknown,
  opts: { reasonRequired: boolean },
) {
  const parsed = CancelBodySchema.safeParse(body);
  if (!parsed.success || (opts.reasonRequired && (parsed.data.reason ?? "").length < 3)) {
    return cancelJson(
      {
        error: opts.reasonRequired && parsed.success ? "reason_required" : "invalid_request",
        message: opts.reasonRequired ? "Tell the renter why you're cancelling." : "Send { expectedTier }.",
      },
      400,
    );
  }
  const { data, error } = await reader.rpc("booking_cancel_paid", {
    target: bookingId,
    p_reason: parsed.data.reason ?? null,
    p_expected_tier: parsed.data.expectedTier,
  });
  if (error) {
    const mapped = mapCancelError(error);
    if (mapped) return cancelJson(mapped.body, mapped.status);
    console.error("[booking] paid cancel failed", { bookingId, error: error.message });
    return cancelJson({ error: "unavailable", message: "Try again shortly." }, 502);
  }
  const result = CancelResultSchema.parse(data);
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (result.refund && db && stripe) {
    try {
      await refundPayment(
        { db, stripe, siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin },
        { ...result.refund, bookingId },
      );
    } catch (err) {
      console.error("[booking] refund deferred to reconciliation", { bookingId, err });
    }
  }
  console.info("[booking] cancelled (paid)", { bookingId, tier: result.tier, refundCents: result.refundCents });
  const { refund: _refund, ...rest } = result;
  return cancelJson(rest);
}

export const isUuid = (id: string) => z.uuid().safeParse(id).success;
