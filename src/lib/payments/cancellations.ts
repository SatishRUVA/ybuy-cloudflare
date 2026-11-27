import { z } from "zod";

/**
 * Paid cancellations (Phase 9b). The database decides the tier and every amount
 * (booking_cancel_quote / booking_cancel_paid); this module only parses and maps errors.
 * Shared by the server routes and the cancel dialog (types only on the client).
 */
export const CancelTierSchema = z.enum(["full", "partial", "late", "owner"]);
export type CancelTier = z.infer<typeof CancelTierSchema>;

const Parts = z.object({
  rental: z.number().int(),
  service_fee: z.number().int(),
  delivery: z.number().int(),
  installation: z.number().int(),
  protection: z.number().int(),
  tax: z.number().int(),
});

export const CancelQuoteSchema = z.object({
  role: z.enum(["renter", "owner"]),
  tier: CancelTierSchema,
  pickupAt: z.string(),
  hoursBefore: z.number(),
  nextTierAt: z.string().nullable(),
  parts: Parts,
  refundCents: z.number().int().nonnegative(),
  /** Owner only. */
  ownerFeeCents: z.number().int().nonnegative().optional(),
  ownerFeePending: z.boolean().optional(),
  cancellationsLeft: z.number().int().nonnegative().nullable().optional(),
  ownerCents: z.number().int().nonnegative().optional(),
  policy: z.object({
    fullRefundHours: z.number().int(),
    partialRefundHours: z.number().int(),
    partialRentalRefundBps: z.number().int(),
    ownerCancelLimit: z.number().int(),
    ownerCancelWindowDays: z.number().int(),
  }).passthrough(),
});
export type CancelQuote = z.infer<typeof CancelQuoteSchema>;

export const CancelResultSchema = z.object({
  status: z.literal("cancelled"),
  tier: CancelTierSchema,
  refundCents: z.number().int().nonnegative(),
  ownerFeeCents: z.number().int().nonnegative().nullable().optional(),
  listingsPaused: z.boolean(),
  refund: z
    .object({
      refundId: z.uuid(),
      stripeKey: z.string(),
      paymentIntentId: z.string(),
      amountCents: z.number().int(),
    })
    .nullable()
    .optional(),
});
export type CancelResult = z.infer<typeof CancelResultSchema>;

export const CancelBodySchema = z.object({
  expectedTier: CancelTierSchema,
  reason: z.string().trim().max(500).optional(),
});

const ERRORS = {
  unauthorized: [401, "Sign in to change this booking."],
  booking_not_found: [404, "We couldn't find that booking."],
  not_cancellable: [409, "This booking can't be cancelled any more."],
  already_cancelled: [409, "This booking is already cancelled."],
  auction_not_cancellable: [409, "Auction bookings can't be cancelled here. Contact support."],
  tier_changed: [409, "The refund changed while you were deciding. Check the new amount."],
  reason_required: [400, "Tell the renter why you're cancelling."],
} as const satisfies Record<string, readonly [number, string]>;
export type CancelErrorCode = keyof typeof ERRORS;

/** Maps a raise_code error from the cancel functions, or null for unexpected errors. */
export function mapCancelError(error: { message: string; details?: string | null }) {
  const code = error.message.trim();
  if (!(code in ERRORS)) return null;
  const [status, message] = ERRORS[code as CancelErrorCode];
  let tier: string | undefined;
  if (code === "tier_changed" && error.details) {
    try {
      tier = (JSON.parse(error.details) as { tier?: string }).tier;
    } catch {
      // informational only
    }
  }
  return { status, body: { error: code as CancelErrorCode, message, ...(tier ? { tier } : {}) } };
}
