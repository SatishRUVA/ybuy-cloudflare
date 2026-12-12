import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { PaymentError, checkoutSessionExpiry, offersOnlyCards } from "./checkout";

const ExtensionSchema = z.object({
  id: z.uuid(),
  newEndDate: z.iso.date(),
  expiresAt: z.iso.datetime({ offset: true }),
  totalCents: z.number().int().positive(),
  chargeClass: z.literal("charge"),
  approvalRequired: z.boolean(),
  checkoutSessionId: z.string().nullable(),
  checkoutExpiresAt: z.iso.datetime({ offset: true }).nullable(),
});

const ERROR_STATUS = {
  extension_not_found: 404,
  extension_closed: 409,
  extension_approval_required: 409,
  extension_payment_in_progress: 409,
  extension_hold_too_short: 409,
  extension_payment_processing: 409,
  invalid_request: 422,
} as const;

const ERROR_MESSAGE: Record<keyof typeof ERROR_STATUS, string> = {
  extension_not_found: "We couldn't find this extension.",
  extension_closed: "This extension request has closed.",
  extension_approval_required: "Waiting for the owner to approve this extension.",
  extension_payment_in_progress: "Finish or close the payment page first.",
  extension_hold_too_short: "There isn't enough time left to start payment.",
  extension_payment_processing: "Your payment is being confirmed. This page updates in a moment.",
  invalid_request: "Check your request and try again.",
};

type ExtensionErrorCode = keyof typeof ERROR_STATUS;

export class ExtensionCheckoutError extends Error {
  constructor(readonly code: ExtensionErrorCode) {
    super(code);
  }
  get status() {
    return ERROR_STATUS[this.code];
  }
  toBody() {
    return { error: this.code, message: ERROR_MESSAGE[this.code] };
  }
}

function isExtensionErrorCode(code: string): code is ExtensionErrorCode {
  return code in ERROR_STATUS;
}

async function call(db: RpcClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const code = error.message.trim();
    if (isExtensionErrorCode(code)) throw new ExtensionCheckoutError(code);
    throw new PaymentError(`${fn}: ${error.message}`);
  }
  return data;
}

/** Creates the renter's Checkout session; begin_extension_checkout records it after Stripe succeeds. */
export async function startExtensionCheckout(
  deps: { db: RpcClient; stripe: Stripe },
  bookingId: string,
  extensionId: string,
  opts: {
    siteUrl: string;
    sessionMinutes: number;
    paymentMethodConfig?: string;
    nowMs?: number;
  },
): Promise<{ url: string }> {
  const pending = ExtensionSchema.safeParse(
    await call(deps.db, "pending_booking_extension", { p_booking: bookingId }),
  );
  if (!pending.success || pending.data.id !== extensionId) {
    throw new ExtensionCheckoutError("extension_not_found");
  }
  const extension = pending.data;

  // The renter left an open payment page: send them back to it rather than starting a second payment.
  if (extension.checkoutSessionId) {
    const open = await deps.stripe.checkout.sessions.retrieve(extension.checkoutSessionId);
    if (open.payment_status === "paid" || open.status === "complete") {
      throw new ExtensionCheckoutError("extension_payment_processing");
    }
    if (open.status === "open" && open.url) return { url: open.url };
  }

  const expiresAt = checkoutSessionExpiry(opts.nowMs ?? Date.now(), opts.sessionMinutes);
  if (expiresAt * 1000 > Date.parse(extension.expiresAt) - 5 * 60_000) {
    throw new ExtensionCheckoutError("extension_hold_too_short");
  }

  const site = opts.siteUrl.replace(/\/$/, "");
  const metadata = { kind: "extension", extension_id: extension.id, booking_id: bookingId };
  const session = await deps.stripe.checkout.sessions.create(
    {
      mode: "payment",
      client_reference_id: extension.id,
      metadata,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: extension.totalCents,
            product_data: {
              name: "Rental extension",
              description: `Return by ${extension.newEndDate}`,
            },
          },
        },
      ],
      ...(opts.paymentMethodConfig ? { payment_method_configuration: opts.paymentMethodConfig } : {}),
      payment_intent_data: {
        transfer_group: `booking_${bookingId}`,
        metadata,
      },
      expires_at: expiresAt,
      success_url: `${site}/bookings/${bookingId}?extension=confirming`,
      cancel_url: `${site}/bookings/${bookingId}`,
    },
    // One key per attempt: a retry after the previous page expired must not reuse it (Stripe rejects
    // a reused key with different parameters), while a double click within the same second still dedupes.
    { idempotencyKey: `extension:${extension.id}:${expiresAt}` },
  );

  if (
    session.payment_status === "paid" ||
    session.status === "expired" ||
    !session.url ||
    session.amount_total !== extension.totalCents ||
    !offersOnlyCards(session.payment_method_types)
  ) {
    const closed = session.status === "expired" ? session : await deps.stripe.checkout.sessions.expire(session.id);
    if (closed.status !== "expired" || closed.payment_status === "paid") {
      throw new PaymentError(`extension session ${session.id} could not be safely closed`);
    }
    throw new PaymentError(`extension session ${session.id} rejected (amount or payment methods)`);
  }

  try {
    await call(deps.db, "begin_extension_checkout", {
      p_extension: extension.id,
      p_session_id: session.id,
      p_session_expires_at: new Date(expiresAt * 1000).toISOString(),
    });
  } catch (err) {
    try {
      const closed = await deps.stripe.checkout.sessions.expire(session.id);
      if (closed.status !== "expired" || closed.payment_status === "paid") {
        throw new PaymentError(`extension session ${session.id} could not be safely closed`);
      }
    } catch (closeError) {
      throw new PaymentError(
        `extension session ${session.id} could not be closed after checkout recording failed: ${String(closeError)}`,
      );
    }
    throw err;
  }

  return { url: session.url };
}
