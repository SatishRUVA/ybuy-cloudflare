"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
// Types only: the server validates every request, so the browser bundle doesn't need zod here.
import type {
  CreateBookingRequest,
  CreateBookingResponse,
  DeliverySlot,
} from "@/lib/booking/schema";
import type { BookingPaymentStatus, CheckoutResponse } from "@/lib/payments/schema";
import { queryKeys } from "./keys";

export class BookingRequestFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingRequestFailed";
  }
}

/** A business rejection from the server (slot full, outside area…), shown inline. */
export class BookingRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "BookingRejected";
  }
}

async function fetchDeliverySlots(
  listingId: string,
  start: string,
  end: string,
  signal?: AbortSignal,
): Promise<DeliverySlot[]> {
  const qs = new URLSearchParams({ start, end });
  const res = await fetch(`/api/listings/${encodeURIComponent(listingId)}/delivery-slots?${qs}`, {
    signal,
  });
  if (!res.ok) throw new BookingRequestFailed(`Delivery windows failed (${res.status})`);
  const body = (await res.json()) as { slots: DeliverySlot[] };
  return body.slots;
}

export function useDeliverySlots(listingId: string, start: string, end: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.deliverySlots(listingId, start, end),
    queryFn: ({ signal }) => fetchDeliverySlots(listingId, start, end, signal),
    enabled,
    staleTime: 15_000,
  });
}

export async function postBooking(req: CreateBookingRequest): Promise<CreateBookingResponse> {
  const res = await fetch("/api/bookings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && body && "booking" in body) return body as unknown as CreateBookingResponse;
  if (res.status >= 400 && res.status < 500 && body && typeof body.error === "string") {
    throw new BookingRejected(body.error, String(body.message ?? "We couldn't book this."), body);
  }
  throw new BookingRequestFailed(`Booking failed (${res.status})`);
}

export function useCreateBooking() {
  return useMutation({ mutationFn: postBooking });
}

async function postJson<T>(url: string, fallback: string): Promise<T> {
  const res = await fetch(url, { method: "POST" });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && body) return body as T;
  if (res.status >= 400 && res.status < 500 && body && typeof body.error === "string") {
    throw new BookingRejected(body.error, String(body.message ?? fallback));
  }
  throw new BookingRequestFailed(`${fallback} (${res.status})`);
}

/** Opens (or reuses) the Stripe Checkout Session; the server prices it from the booking. */
export function startCheckout(bookingId: string): Promise<CheckoutResponse> {
  return postJson(`/api/bookings/${encodeURIComponent(bookingId)}/checkout`, "We couldn't open payment.");
}

export function useStartCheckout() {
  return useMutation({ mutationFn: startCheckout });
}

export function useCancelBooking() {
  return useMutation({
    mutationFn: (bookingId: string) =>
      postJson<{ status: string }>(
        `/api/bookings/${encodeURIComponent(bookingId)}/cancel`,
        "We couldn't change this booking.",
      ),
  });
}

async function fetchBookingStatus(id: string, signal?: AbortSignal): Promise<BookingPaymentStatus> {
  const res = await fetch(`/api/bookings/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
  if (res.status === 404) throw new BookingRejected("booking_not_found", "We couldn't find this booking.");
  if (!res.ok) throw new BookingRequestFailed(`Booking status failed (${res.status})`);
  return (await res.json()) as BookingPaymentStatus;
}

/**
 * Booking + payment status. While `poll` is on and the booking awaits payment, refetches every
 * 2 s (the webhook confirms; the browser redirect never does).
 */
export function useBookingStatus(id: string, poll: boolean) {
  return useQuery({
    queryKey: queryKeys.bookingStatus(id),
    queryFn: ({ signal }) => fetchBookingStatus(id, signal),
    refetchInterval: (q) =>
      poll &&
      ((q.state.data?.status === "pending_payment" && q.state.data.paymentStatus === "unpaid") ||
        q.state.data?.status === "requested")
        ? 2_000
        : false,
    retry: (n, err) => !(err instanceof BookingRejected) && n < 3,
  });
}
