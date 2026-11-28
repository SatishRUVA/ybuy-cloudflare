"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HandoffState, PickupSlots } from "@/lib/handoff/types";
import { queryKeys } from "./keys";

/** A rule the server refused (window full, PIN wrong…). The message is already user-facing. */
export class HandoffRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HandoffRejected";
  }
}

async function parse<T>(res: Response, fallback: string): Promise<T> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && body) return body as T;
  if (body && typeof body.error === "string" && res.status < 500) {
    throw new HandoffRejected(
      body.error,
      String(body.message ?? fallback),
      (body.detail as Record<string, unknown> | undefined) ?? undefined,
    );
  }
  throw new Error(`${fallback} (${res.status})`);
}

export function usePickupSlots(listingId: string, date: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.pickupSlots(listingId, date),
    enabled,
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/listings/${encodeURIComponent(listingId)}/pickup-slots?date=${date}`, { signal });
      return parse<PickupSlots>(res, "Pickup windows failed");
    },
  });
}

/** The viewer's handoff state. Polls lightly: the other person's taps change it. */
export function useHandoffState(bookingId: string, pollMs = 8_000) {
  return useQuery({
    queryKey: queryKeys.handoff(bookingId),
    refetchInterval: pollMs,
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/bookings/${encodeURIComponent(bookingId)}/handoff`, { signal, cache: "no-store" });
      return parse<HandoffState>(res, "We couldn't load the handoff.");
    },
  });
}

type ActionArgs = { scope: "legs" | "handoff" | "claim"; target: string; action: string; body?: Record<string, unknown> };

/** POSTs one handoff action and refreshes the state. Booking ids go through `target` for legs routes. */
export function useHandoffAction(bookingId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ scope, target, action, body }: ActionArgs) => {
      const url =
        scope === "legs"
          ? `/api/bookings/${encodeURIComponent(bookingId)}/legs/${encodeURIComponent(target)}/${action}`
          : scope === "claim"
            ? `/api/bookings/${encodeURIComponent(bookingId)}/damage-claim${action === "file" ? "" : `/${action}`}`
            : `/api/bookings/${encodeURIComponent(bookingId)}/handoff/${action}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      return parse<Record<string, unknown>>(res, "That didn't go through.");
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.handoff(bookingId) });
    },
  });
}
