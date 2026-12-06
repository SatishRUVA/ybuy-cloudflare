import { NextResponse } from "next/server";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { deliverPendingEmails } from "@/lib/notifications/email";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Params = { params: Promise<{ id: string; action: string }> };
type RpcResult = { outcome?: string; paymentIntentId?: string; amountCents?: number };

function rpcStatus(message: string): number {
  if (message === "unauthorized") return 401;
  if (message === "booking_not_found") return 404;
  return 409;
}

async function sendQueuedEmails(db: NonNullable<ReturnType<typeof getSupabaseAdminClient>>) {
  try {
    await deliverPendingEmails(db, { siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? "" });
  } catch (err) {
    console.error("[booking-requests] email delivery deferred", { err });
  }
}

async function accept(bookingId: string, reader: NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>) {
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db || !stripe) return json({ error: "unavailable", message: "Payments are temporarily unavailable." }, 503);

  const started = await reader.rpc("booking_request_accept_start", { p_booking: bookingId });
  if (started.error) {
    return json({ error: started.error.message, message: "This request can no longer be accepted." }, rpcStatus(started.error.message));
  }
  const start = started.data as RpcResult | null;
  if (start?.outcome === "already_accepted") return json({ status: "accepted" });
  if (start?.outcome !== "capture" || !start.paymentIntentId) {
    return json({ error: start?.outcome ?? "not_pending", message: "This request is no longer waiting for a reply." }, 409);
  }

  let captured: { id: string; amount_received: number; status: string };
  try {
    captured = await stripe.paymentIntents.capture(
      start.paymentIntentId,
      {},
      { idempotencyKey: `booking-accept:${bookingId}` },
    );
  } catch (captureError) {
    let current: Awaited<ReturnType<typeof stripe.paymentIntents.retrieve>>;
    try {
      current = await stripe.paymentIntents.retrieve(start.paymentIntentId);
    } catch (retrieveError) {
      console.error("[booking-requests] capture state unknown", { bookingId, captureError, retrieveError });
      return json({ error: "capture_state_unknown", message: "We couldn't confirm the payment. Try again shortly." }, 502);
    }
    if (current.status !== "succeeded") {
      const failed = await db.rpc("booking_request_accept_failed", {
        p_booking: bookingId,
        p_reason: captureError instanceof Error ? captureError.message : String(captureError),
      });
      if (failed.error) throw new Error(`booking_request_accept_failed: ${failed.error.message}`);
      if (current.status !== "canceled") {
        try {
          await stripe.paymentIntents.cancel(current.id, undefined, {
            idempotencyKey: `booking-request-cancel:${bookingId}`,
          });
          await db.rpc("booking_request_cancel_recorded", { p_booking: bookingId });
        } catch (cancelError) {
          console.error("[booking-requests] failed authorization cancellation deferred", { bookingId, cancelError });
        }
      }
      await sendQueuedEmails(db);
      return json({ error: "capture_failed", message: "The booking could not be confirmed. The renter has been notified." }, 502);
    }
    captured = current;
  }

  const completed = await db.rpc("booking_request_accept_complete", {
    p_booking: bookingId,
    p_payment_intent: captured.id,
    p_amount_cents: captured.amount_received,
  });
  if (completed.error) throw new Error(`booking_request_accept_complete: ${completed.error.message}`);
  const outcome = completed.data as RpcResult | null;
  if (outcome?.outcome !== "confirmed" && outcome?.outcome !== "already_applied") {
    return json({ error: outcome?.outcome ?? "capture_failed", message: "The booking could not be confirmed." }, 409);
  }
  await sendQueuedEmails(db);
  return json({ status: "accepted" });
}

async function decline(
  bookingId: string,
  reason: string | undefined,
  reader: NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>,
) {
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db) return json({ error: "unavailable", message: "Requests are temporarily unavailable." }, 503);
  const result = await reader.rpc("booking_request_decline", {
    p_booking: bookingId,
    p_reason: reason ?? null,
  });
  if (result.error) {
    return json({ error: result.error.message, message: "This request can no longer be declined." }, rpcStatus(result.error.message));
  }
  const outcome = result.data as RpcResult | null;
  if (outcome?.outcome !== "declined") {
    return json({ error: outcome?.outcome ?? "not_pending", message: "This request is no longer waiting for a reply." }, 409);
  }
  if (outcome.paymentIntentId && stripe) {
    try {
      await stripe.paymentIntents.cancel(outcome.paymentIntentId, undefined, {
        idempotencyKey: `booking-request-cancel:${bookingId}`,
      });
      await db.rpc("booking_request_cancel_recorded", { p_booking: bookingId });
    } catch (err) {
      console.error("[booking-requests] authorization cancellation deferred", { bookingId, err });
    }
  }
  await sendQueuedEmails(db);
  return json({ status: "declined" });
}

export async function POST(request: Request, { params }: Params) {
  const { id, action } = await params;
  if (!z.uuid().safeParse(id).success || !["accept", "decline"].includes(action)) {
    return json({ error: "not_found", message: "This request couldn't be found." }, 404);
  }
  const reader = await getSupabaseServerClient();
  if (!reader) return json({ error: "unavailable", message: "Requests are temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);

  let reason: string | undefined;
  if (action === "decline") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_request", message: "Send a JSON body." }, 400);
    }
    const parsed = z.object({ reason: z.string().trim().max(500).optional() }).safeParse(body);
    if (!parsed.success) return json({ error: "invalid_request", message: "The reason is too long." }, 400);
    reason = parsed.data.reason;
  }

  try {
    return action === "accept" ? await accept(id, reader) : await decline(id, reason, reader);
  } catch (err) {
    console.error("[booking-requests] action failed", { bookingId: id, action, err });
    return json({ error: "failed", message: "We couldn't complete that action. Try again." }, 502);
  }
}
