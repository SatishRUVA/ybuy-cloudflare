"use client";

import { Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { BookingRejected, useCancelBooking, useStartCheckout } from "@/lib/queries/use-booking";

/**
 * Pending-payment actions, reusing the existing checkout and cancel routes. The server decides
 * whether the hold is still alive; a refusal is shown here. Auction bookings can't be cancelled.
 */
export function PendingActions({ bookingId, canCancel }: { bookingId: string; canCancel: boolean }) {
  const router = useRouter();
  const checkout = useStartCheckout();
  const cancel = useCancelBooking();
  const busy = checkout.isPending || cancel.isPending;
  const error = checkout.error ?? cancel.error;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <Button
          size="sm"
          loading={checkout.isPending}
          disabled={busy}
          onClick={() =>
            checkout.mutate(bookingId, {
              onSuccess: ({ url }) => window.location.assign(url),
              onError: () => router.refresh(),
            })
          }
        >
          <Lock aria-hidden="true" />
          Continue to payment
        </Button>
        {canCancel ? (
          <Button
            size="sm"
            variant="secondary"
            loading={cancel.isPending}
            disabled={busy}
            onClick={() => cancel.mutate(bookingId, { onSuccess: () => router.refresh() })}
          >
            Cancel booking
          </Button>
        ) : null}
      </div>
      {error ? (
        <Banner
          tone="error"
          title="That didn't work"
          description={error instanceof BookingRejected ? error.message : "Try again in a moment."}
        />
      ) : null}
    </div>
  );
}
