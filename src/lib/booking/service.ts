import { payNowExtra } from "@/lib/payments/pay-now";
import { quoteAmounts } from "@/lib/quote/engine";
import type { QuoteErrorBody, QuoteRequest } from "@/lib/quote/schema";
import { quoteListing } from "@/lib/quote/service";
import type { RpcClient } from "@/lib/search/service";
import {
  BOOKING_ERROR_MESSAGE,
  BOOKING_ERROR_STATUS,
  CreatedBookingSchema,
  DeliverySlotsSchema,
  type BookingErrorCode,
  type CreateBookingRequest,
  type CreateBookingResponse,
  type DeliverySlot,
} from "./schema";

export class BookingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingError";
  }
}

export type BookingFailure = {
  ok: false;
  status: number;
  body: {
    error: string;
    message: string;
    reason?: string;
    unitsAvailable?: number;
    payNowUrl?: string;
    quoteTotalCents?: number;
    newTotalCents?: number;
  };
};
export type CreateBookingResult = { ok: true; value: CreateBookingResponse } | BookingFailure;

const isBookingErrorCode = (s: string): s is BookingErrorCode => s in BOOKING_ERROR_STATUS;

/** The quote request that prices a booking (same engine as the listing card, plus extras). */
export function bookingQuoteRequest(req: CreateBookingRequest): QuoteRequest {
  const delivery = req.handoff === "delivery" ? req.delivery : undefined;
  return {
    listingId: req.listingId,
    startDate: req.startDate,
    endDate: req.endDate,
    quantity: req.quantity,
    handoff: req.handoff,
    extras: {
      ...(delivery ? { deliveryType: delivery.type, deliveryZip: delivery.zip } : {}),
      installation: req.installation === true,
      protection: req.protection === true,
    },
  };
}

/** Maps a create_booking database error to an HTTP answer, or null for unexpected errors. */
export function mapBookingDbError(error: {
  message: string;
  details?: string | null;
}): BookingFailure | null {
  const code = error.message.trim();
  if (!isBookingErrorCode(code)) return null;
  let unitsAvailable: number | undefined;
  if (code === "insufficient_quantity" && error.details) {
    try {
      const parsed = JSON.parse(error.details) as { unitsAvailable?: unknown };
      if (typeof parsed.unitsAvailable === "number") unitsAvailable = parsed.unitsAvailable;
    } catch {
      // details are informational only
    }
  }
  return {
    ok: false,
    status: BOOKING_ERROR_STATUS[code],
    body: {
      error: code,
      message: BOOKING_ERROR_MESSAGE[code],
      ...(unitsAvailable !== undefined ? { unitsAvailable } : {}),
      ...payNowExtra(code),
    },
  };
}

/**
 * Creates a pending_payment booking.
 * 1. Prices the request with the quote engine from server-read facts (`reader`, RLS-bound).
 * 2. Calls public.create_booking with the service role (`writer`), which re-checks every rule
 *    (own listing, dates, quantity, availability under a row lock, radius, slots) and holds the
 *    dates and units for platform_config.booking_hold_minutes.
 */
export async function createBooking(
  reader: RpcClient,
  writer: RpcClient,
  renterId: string,
  req: CreateBookingRequest,
  today: string,
): Promise<CreateBookingResult> {
  if (req.handoff === "delivery" && !req.delivery) {
    return failWith("address_required");
  }
  if (req.handoff === "pickup" && (req.delivery || req.installation)) {
    return failWith("invalid_request");
  }

  const priced = await quoteListing(reader, bookingQuoteRequest(req), today);
  if (!priced.ok) {
    return { ok: false, status: priced.status, body: priced.body as QuoteErrorBody };
  }
  const quote = priced.quote;
  if (quote.total.amountCents > req.quoteTotalCents) {
    return {
      ok: false,
      status: BOOKING_ERROR_STATUS.price_changed,
      body: {
        error: "price_changed",
        message: BOOKING_ERROR_MESSAGE.price_changed,
        quoteTotalCents: req.quoteTotalCents,
        newTotalCents: quote.total.amountCents,
      },
    };
  }
  const delivery = req.handoff === "delivery" ? req.delivery : undefined;

  const { data, error } = await writer.rpc("create_booking", {
    renter: renterId,
    target: req.listingId,
    start_date: req.startDate,
    end_date: req.endDate,
    quantity: req.quantity,
    handoff: req.handoff,
    amounts: quoteAmounts(quote),
    quote,
    p_pricing_inputs: priced.pricingInputs,
    protection: req.protection === true,
    installation: req.installation === true,
    delivery_type: delivery?.type ?? null,
    delivery_street: delivery?.street ?? null,
    delivery_unit: delivery?.unit || null,
    delivery_postal_code: delivery?.zip ?? null,
    drop_off_slot: delivery?.dropOffSlotId ?? null,
    return_slot: delivery?.returnSlotId ?? null,
    pickup_window: req.pickupSlot ?? null,
    return_window: req.returnSlot ?? null,
  });
  if (error) {
    const mapped = mapBookingDbError(error as { message: string; details?: string | null });
    if (mapped?.body.error === "price_changed") {
      const current = await quoteListing(reader, bookingQuoteRequest(req), today);
      if (!current.ok) return { ok: false, status: current.status, body: current.body as QuoteErrorBody };
      return {
        ...mapped,
        body: {
          ...mapped.body,
          quoteTotalCents: req.quoteTotalCents,
          newTotalCents: current.quote.total.amountCents,
        },
      };
    }
    if (mapped) return mapped;
    throw new BookingError(error.message);
  }
  return { ok: true, value: { booking: CreatedBookingSchema.parse(data), quote } };
}

function failWith(code: BookingErrorCode): BookingFailure {
  return {
    ok: false,
    status: BOOKING_ERROR_STATUS[code],
    body: { error: code, message: BOOKING_ERROR_MESSAGE[code] },
  };
}

/** Delivery windows on the pickup and return dates, with a `full` flag (published only). */
export async function fetchDeliverySlots(
  client: RpcClient,
  listingId: string,
  startDate: string,
  endDate: string,
): Promise<DeliverySlot[]> {
  const { data, error } = await client.rpc("get_delivery_slots", {
    target: listingId,
    start_date: startDate,
    end_date: endDate,
  });
  if (error) throw new BookingError(error.message);
  return DeliverySlotsSchema.parse(data ?? []);
}
