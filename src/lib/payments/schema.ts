import { UNPAID_BALANCE_MESSAGE } from "./pay-now";
import { z } from "zod";
import { BookingStatusSchema } from "@/lib/booking/schema";
import { HandoffSchema, IsoDate } from "@/lib/quote/schema";

/** Integer-cent snapshot written by create_booking (bookings table). */
export const BookingAmountsSchema = z.object({
  rentalCents: z.number().int().min(0),
  discountCents: z.number().int().min(0),
  serviceFeeCents: z.number().int().min(0),
  deliveryCents: z.number().int().min(0),
  installationCents: z.number().int().min(0),
  protectionCents: z.number().int().min(0),
  taxCents: z.number().int().min(0),
  totalCents: z.number().int().min(0),
  holdCents: z.number().int().min(0),
});
export type BookingAmounts = z.infer<typeof BookingAmountsSchema>;

/** public.checkout_context (service role). */
export const CheckoutContextSchema = z.object({
  booking: z.object({
    id: z.uuid(),
    status: BookingStatusSchema,
    expiresAt: z.string().nullable(),
    bookingMode: z.enum(["instant", "request"]).default("instant"),
    listingId: z.uuid(),
    listingTitle: z.string(),
    startDate: IsoDate,
    endDate: IsoDate,
    quantity: z.number().int().min(1),
    handoff: HandoffSchema,
    currency: z.literal("usd"),
    amounts: BookingAmountsSchema,
  }),
  openSession: z
    .object({ id: z.string(), url: z.string().nullable(), expiresAt: z.string() })
    .nullable(),
  attempt: z.number().int().min(0),
  customerId: z.string().nullable(),
  renterEmail: z.string().nullable(),
  sessionMinutes: z.number().int().min(30).max(1440),
  /** Set when the booking is an auction offer: starting payment extends its hold. */
  auctionId: z.uuid().nullish(),
});
export type CheckoutContext = z.infer<typeof CheckoutContextSchema>;

export const CheckoutResponseSchema = z.object({
  url: z.url(),
  sessionId: z.string(),
  expiresAt: z.string(),
  reused: z.boolean(),
});
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;

/** Result of apply_stripe_event / payment_session_completed / payment_session_closed. */
export const PaymentOutcomeSchema = z.object({
  outcome: z.enum([
    "confirmed",
    "refund_required",
    "released",
    "already_applied",
    "duplicate",
    "awaiting_payment",
    "ignored",
    // Deposit holds (Phase 8a, payment_intent.* events)
    "authorized",
    "requires_action",
    "failed",
    "renewal_failed",
    "release_required",
    "hold_lost",
    "hold_cancelled",
    "hold_payment_failed",
    "request_placed",
    "request_expired",
    "declined",
    "expired",
    "capture_failed",
    "capture",
    "booking_not_pending",
  ]),
  bookingId: z.uuid().optional(),
  cancelPaymentIntentId: z.string().nullable().optional(),
  actionDeadline: z.string().optional(),
  paymentIntentId: z.string().optional(),
  amountCents: z.number().int().optional(),
  reason: z.string().optional(),
  /** payment_refunds row to send (late payments). */
  refundId: z.uuid().nullish(),
  /** That row's Stripe idempotency key (rows from before 9a keep refund:<payment intent>). */
  refundStripeKey: z.string().nullish(),
});
export type PaymentOutcome = z.infer<typeof PaymentOutcomeSchema>;

export const ReconcileCandidatesSchema = z.object({
  pending: z.array(z.object({ bookingId: z.uuid(), sessionId: z.string() })),
  stale: z.array(z.object({ bookingId: z.uuid(), sessionId: z.string() })),
  refunds: z.array(
    z.object({
      refundId: z.uuid(),
      idempotencyKey: z.string(),
      stripeKey: z.string().optional(),
      paymentIntentId: z.string(),
      bookingId: z.uuid(),
      amountCents: z.number().int(),
    }),
  ),
});
export const RequestCancelCandidatesSchema = z.array(
  z.object({ bookingId: z.uuid(), paymentIntentId: z.string() }),
);

/** Result of apply_stripe_money_event (transfer.*, charge.*, refund.*; Phase 9a). */
export const MoneyEventOutcomeSchema = z.object({
  outcome: z.string(),
  bookingId: z.uuid().nullish(),
  paymentIntentId: z.string().optional(),
  amountCents: z.number().int().optional(),
  refundId: z.uuid().optional(),
  refundStripeKey: z.string().optional(),
});
export type MoneyEventOutcome = z.infer<typeof MoneyEventOutcomeSchema>;

/** public.get_booking_payment_status (renter only). Polled by the success and cancel pages. */
export const BookingPaymentStatusSchema = z.object({
  id: z.uuid(),
  serverNow: z.string().optional(),
  publicCode: z.string().nullable().optional(),
  cardLast4: z.string().nullable().optional(),
  status: BookingStatusSchema,
  expiresAt: z.string().nullable(),
  paymentStatus: z.enum(["unpaid", "paid", "refund_pending", "refunded"]),
  sessionOpen: z.boolean(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  startDate: IsoDate,
  endDate: IsoDate,
  quantity: z.number().int(),
  handoff: HandoffSchema,
  totalCents: z.number().int(),
  /** Auction offer bookings only. finishPaymentBy is set once payment has started. */
  auction: z.object({ id: z.uuid(), finishPaymentBy: z.string().nullable() }).nullish(),
  bookingRequest: z
    .object({
      status: z.enum(["checkout", "pending", "accepting", "accepted", "declined", "expired", "capture_failed"]),
      replyBy: z.string().nullable(),
      failureReason: z.string().nullable(),
      ownerFirstName: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type BookingPaymentStatus = z.infer<typeof BookingPaymentStatusSchema>;

/** Stable API errors for the payment routes. */
export const PAYMENT_ERROR_STATUS = {
  booking_not_found: 404,
  already_confirmed: 409,
  hold_expired: 409,
  hold_ending: 409,
  not_cancellable: 409,
  unpaid_balance: 409,
} as const;
export type PaymentErrorCode = keyof typeof PAYMENT_ERROR_STATUS;

export const PAYMENT_ERROR_MESSAGE: Record<PaymentErrorCode, string> = {
  booking_not_found: "We couldn't find this booking.",
  already_confirmed: "This booking is already paid.",
  hold_expired: "Your hold on these dates ended. Start again from the listing.",
  hold_ending: "Your hold is about to end. Start again from the listing.",
  not_cancellable: "This booking can't be changed any more.",
  unpaid_balance: UNPAID_BALANCE_MESSAGE,
};
