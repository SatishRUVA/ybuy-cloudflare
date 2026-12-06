import { UNPAID_BALANCE_MESSAGE } from "@/lib/payments/pay-now";
import { z } from "zod";
import {
  DeliveryTypeSchema,
  HandoffSchema,
  IsoDate,
  QuoteSchema,
  ZipCode,
} from "@/lib/quote/schema";

/** The client quote is an acceptance guard; the server always recalculates the payable amount. */
export const CreateBookingRequestSchema = z.strictObject({
  listingId: z.uuid(),
  startDate: IsoDate,
  endDate: IsoDate,
  quantity: z.number().int().min(1).max(999),
  quoteTotalCents: z.number().int().nonnegative(),
  handoff: HandoffSchema,
  protection: z.boolean().optional(),
  installation: z.boolean().optional(),
  delivery: z
    .strictObject({
      type: DeliveryTypeSchema,
      street: z.string().trim().min(3, "Enter a street address").max(200),
      unit: z.string().trim().max(40).optional(),
      zip: ZipCode,
      dropOffSlotId: z.uuid().optional(),
      returnSlotId: z.uuid().optional(),
    })
    .optional(),
  /** Pickup-hours window starts (UTC ISO) for the legs the renter handles (see pickup-slots). */
  pickupSlot: z.iso.datetime({ offset: true }).optional(),
  returnSlot: z.iso.datetime({ offset: true }).optional(),
});
export type CreateBookingRequest = z.infer<typeof CreateBookingRequestSchema>;

export const BookingStatusSchema = z.enum([
  "draft",
  "pending_payment",
  "requested",
  "confirmed",
  "declined",
  "expired",
  "cancelled",
]);
export type BookingStatus = z.infer<typeof BookingStatusSchema>;

export const CreatedBookingSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable().optional(),
  status: BookingStatusSchema,
  expiresAt: z.string(),
});

export const CreateBookingResponseSchema = z.object({
  booking: CreatedBookingSchema,
  quote: QuoteSchema,
});
export type CreateBookingResponse = z.infer<typeof CreateBookingResponseSchema>;

/** Stable error codes raised by public.create_booking (message of SQLSTATE P0001). */
export const BOOKING_ERROR_STATUS = {
  listing_not_found: 404,
  own_listing: 403,
  invalid_request: 400,
  invalid_dates: 400,
  address_required: 400,
  unknown_zip: 400,
  delivery_unavailable: 400,
  trip_fee_over_max: 400,
  installation_unavailable: 400,
  slot_required: 400,
  slot_invalid: 400,
  dates_unavailable: 409,
  insufficient_quantity: 409,
  outside_delivery_area: 409,
  slot_full: 409,
  pickup_slot_required: 400,
  pickup_slot_invalid: 400,
  pickup_slot_full: 409,
  request_already_pending: 409,
  request_pickup_required: 400,
  request_too_soon: 400,
  unpaid_balance: 409,
  price_changed: 409,
  rate_limited: 429,
} as const;
export type BookingErrorCode = keyof typeof BOOKING_ERROR_STATUS;

export const BOOKING_ERROR_MESSAGE: Record<BookingErrorCode, string> = {
  listing_not_found: "This listing isn't available.",
  own_listing: "You can't book your own listing.",
  invalid_request: "Check your booking details and try again.",
  invalid_dates: "Check the dates and try again.",
  address_required: "Add a delivery address and choose a delivery option.",
  unknown_zip: "We don't recognise that ZIP code. Check it and try again.",
  delivery_unavailable: "Delivery isn't available for this listing. Choose pickup instead.",
  trip_fee_over_max: "Delivery isn't available for this listing. Choose pickup instead.",
  installation_unavailable: "Installation isn't available with this option.",
  slot_required: "Choose a delivery time window.",
  slot_invalid: "That delivery window isn't available. Choose another.",
  dates_unavailable: "Some of these dates aren't available. Try different dates.",
  insufficient_quantity: "Not enough units are free for these dates.",
  outside_delivery_area: "This address is outside the owner's delivery area.",
  slot_full: "That delivery window just filled up. Choose another.",
  pickup_slot_required: "Choose a pickup and return time window.",
  pickup_slot_invalid: "That pickup window isn't available. Choose another.",
  pickup_slot_full: "That pickup window just filled up. Choose another.",
  request_already_pending: "You already have a pending request for this listing.",
  request_pickup_required: "Choose an available pickup time before requesting to book.",
  request_too_soon: "Too soon to request. Pick later dates.",
  unpaid_balance: UNPAID_BALANCE_MESSAGE,
  price_changed: "The price changed. Confirm the new total to continue.",
  rate_limited: "You are doing that too fast. Wait a moment and try again.",
};

export const DeliverySlotSchema = z.object({
  id: z.uuid(),
  date: IsoDate,
  windowStart: z.string().regex(/^\d{2}:\d{2}$/),
  windowEnd: z.string().regex(/^\d{2}:\d{2}$/),
  /** Listing zone; the window is wall-clock time in it. */
  timezone: z.string().nullable().optional(),
  full: z.boolean(),
});
export type DeliverySlot = z.infer<typeof DeliverySlotSchema>;
export const DeliverySlotsSchema = z.array(DeliverySlotSchema);
