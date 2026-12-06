"use client";

import { CalendarClock, CircleCheck, CircleX, Lock, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { LocalTime } from "@/components/ui/local-time";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { Spinner } from "@/components/ui/spinner";
import { Countdown } from "@/components/auction/countdown";
import type { BookingPaymentStatus } from "@/lib/payments/schema";
import {
  BookingRejected,
  useBookingStatus,
  useCancelBooking,
  useStartCheckout,
} from "@/lib/queries/use-booking";
import { formatCents } from "@/lib/search/format";
import { formatDateSpan } from "./format";

type Props = { bookingId: string; mode: "success" | "cancelled" };

const card = "mx-auto flex max-w-xl flex-col items-start gap-4 rounded-lg border border-border bg-card p-5";
const SLOW_AFTER_MS = 30_000;

function reviewUrl(b: BookingPaymentStatus): string {
  const qs = new URLSearchParams({
    start: b.startDate,
    end: b.endDate,
    qty: String(b.quantity),
    handoff: b.handoff,
  });
  return `/book/${encodeURIComponent(b.listingId)}/review?${qs}`;
}

const clock = (iso: string) => <LocalTime iso={iso} variant="time" />;

function Summary({ b }: { b: BookingPaymentStatus }) {
  const units = `${b.quantity} ${b.quantity === 1 ? "unit" : "units"}`;
  return (
    <p className="text-body-md text-muted-foreground" data-testid="booking-summary">
      {b.listingTitle} · {formatDateSpan(b.startDate, b.endDate)} · {units} · Total{" "}
      {formatCents(b.totalCents)} · reference{" "}
      <span className="font-mono">{b.publicCode ?? b.id.slice(0, 8)}</span>
    </p>
  );
}

function useElapsed(running: boolean): number {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [running]);
  return now - start;
}

/**
 * After Stripe Checkout. Success: polls until the webhook confirms (the redirect alone never
 * confirms). Cancelled: offers to return to payment or change the booking while the hold lasts.
 */
export function PaymentStatusView({ bookingId, mode }: Props) {
  const ids = useId();
  const router = useRouter();
  const status = useBookingStatus(bookingId, mode === "success");
  const checkout = useStartCheckout();
  const cancel = useCancelBooking();
  const b = status.data;
  const waiting = mode === "success" && b?.status === "pending_payment" && b.paymentStatus === "unpaid";
  const elapsed = useElapsed(waiting);

  if (status.isPending) {
    return (
      <section className={card} aria-busy="true">
        <p className="flex items-center gap-2 text-body-md">
          <Spinner label="Loading booking" /> Checking your booking…
        </p>
      </section>
    );
  }
  if (status.isError || !b) {
    return (
      <ErrorState
        title="We couldn't load this booking"
        description={
          status.error instanceof BookingRejected
            ? status.error.message
            : "Check your connection and try again."
        }
        onRetry={() => void status.refetch()}
      />
    );
  }

  const heading = (icon: React.ReactNode, text: string) => (
    <>
      {icon}
      <h1 id={`${ids}-h`} className="text-headline-md text-foreground">
        {text}
      </h1>
    </>
  );

  if (b.status === "confirmed") {
    return (
      <section aria-labelledby={`${ids}-h`} className={card}>
        {heading(<CircleCheck aria-hidden="true" className="size-8 text-success" />, "Booking confirmed")}
        <p className="text-body-lg text-foreground">
          You&apos;re all set. We&apos;ve emailed your confirmation and let the owner know.
        </p>
        <Summary b={b} />
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <Link href="/activity">See your bookings</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href={`/listings/${b.listingId}`}>Back to the listing</Link>
          </Button>
        </div>
      </section>
    );
  }

  if (b.status === "requested" && b.bookingRequest?.replyBy) {
    const offsetMs = b.serverNow ? Date.parse(b.serverNow) - Date.now() : 0;
    return (
      <section aria-labelledby={`${ids}-h`} className={card}>
        {heading(<CalendarClock aria-hidden="true" className="size-8 text-primary" />, "Request sent")}
        <p className="text-body-lg text-foreground">
          Your card isn&apos;t charged unless {b.bookingRequest.ownerFirstName || "the owner"} accepts by{" "}
          <LocalTime iso={b.bookingRequest.replyBy} variant="time" />.
        </p>
        <p className="text-label-lg text-muted-foreground">
          Reply by <Countdown targetIso={b.bookingRequest.replyBy} offsetMs={offsetMs} />
        </p>
        <Summary b={b} />
        <Button asChild variant="secondary">
          <Link href={`/bookings/${b.id}`}>View booking</Link>
        </Button>
      </section>
    );
  }

  if (b.status === "expired" || b.status === "cancelled" || b.status === "declined") {
    const refunding = b.paymentStatus === "refund_pending" || b.paymentStatus === "refunded";
    const tooSoon = b.bookingRequest?.failureReason === "too_soon";
    const captureFailed = b.bookingRequest?.status === "capture_failed";
    return (
      <section aria-labelledby={`${ids}-h`} className={card}>
        {heading(
          <CircleX aria-hidden="true" className="size-8 text-muted-foreground" />,
          tooSoon
            ? "Too soon to request"
            : captureFailed
              ? "Request could not be confirmed"
              : b.status === "declined"
                ? "Request declined"
                : b.status === "cancelled"
                ? "Booking cancelled"
                : "Your hold ended",
        )}
        {refunding ? (
          <Banner
            tone="warning"
            title="Your payment is being refunded"
            description={`Your payment arrived after the hold on these dates ended, so the booking wasn't confirmed. We're refunding ${formatCents(b.totalCents)} to your card.`}
          />
        ) : (
          <p className="text-body-lg text-foreground">
            {tooSoon
              ? "Too soon to request. Pick later dates."
              : captureFailed
                ? "Your card wasn’t charged. The owner has been notified."
                : "You weren&apos;t charged. The dates may still be free."}
          </p>
        )}
        <Summary b={b} />
        <Button asChild>
          <Link href={reviewUrl(b)}>
            <RotateCcw aria-hidden="true" />
            Start again
          </Link>
        </Button>
      </section>
    );
  }

  if (mode === "success") {
    return (
      <section aria-labelledby={`${ids}-h`} aria-busy="true" className={card}>
        {heading(<Spinner label="Confirming payment" className="text-primary" />, "Confirming your payment…")}
        <p className="text-body-lg text-foreground">
          This usually takes a few seconds. Please don&apos;t pay again.
        </p>
        {elapsed >= SLOW_AFTER_MS ? (
          <Banner
            tone="info"
            title="Still confirming"
            description="Stripe hasn't told us yet. You can leave this page; we'll email you as soon as it's confirmed."
          />
        ) : null}
        <Summary b={b} />
      </section>
    );
  }

  // Cancelled at Stripe: the hold (and the open session) may still be active.
  const busy = checkout.isPending || cancel.isPending || checkout.isSuccess;
  const actionError = checkout.error ?? cancel.error;
  return (
    <section aria-labelledby={`${ids}-h`} className={card}>
      {heading(<CalendarClock aria-hidden="true" className="size-8 text-primary" />, "Payment not finished")}
      <p className="text-body-lg text-foreground" data-testid="hold-until">
        You haven&apos;t been charged.{" "}
        {b.auction?.finishPaymentBy
          ? <>Finish payment by {clock(b.auction.finishPaymentBy)}.</>
          : <>We&apos;re holding your dates until {b.expiresAt ? clock(b.expiresAt) : "shortly"}.</>}
      </p>
      <Summary b={b} />
      {actionError ? (
        <Banner
          tone="error"
          title="That didn't work"
          description={
            actionError instanceof BookingRejected ? actionError.message : "Try again in a moment."
          }
        />
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={busy}
          onClick={() =>
            checkout.mutate(b.id, {
              onSuccess: ({ url }) => window.location.assign(url),
              onError: () => void status.refetch(),
            })
          }
        >
          <Lock aria-hidden="true" />
          Return to payment
        </Button>
        {b.auction ? null : (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              cancel.mutate(b.id, {
                onSuccess: () => router.push(reviewUrl(b)),
                onError: () => void status.refetch(),
              })
            }
          >
            Change booking
          </Button>
        )}
      </div>
    </section>
  );
}
