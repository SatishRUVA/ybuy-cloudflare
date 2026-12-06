import { CalendarClock, Heart } from "lucide-react";
import { HandoffSummary } from "@/components/booking/listing-window";
import Link from "next/link";
import { formatDateSpan } from "@/components/booking/format";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import { BID_STATE, BOOKING_STATUS, NEXT_ACTION } from "@/lib/dashboard/format";
import type { RenterBid, RenterBooking, SavedItem } from "@/lib/dashboard/schema";
import { formatCents, formatDailyRate } from "@/lib/search/format";
import { MoneyFlagPills } from "./money-flags";
import { PendingActions } from "./pending-actions";
import { Thumb, cardClass } from "./dash-ui";

export function BookingCard({ b }: { b: RenterBooking }) {
  const status = BOOKING_STATUS[b.status];
  const next = NEXT_ACTION[b.nextAction];
  const units = `${b.quantity} ${b.quantity === 1 ? "unit" : "units"}`;
  return (
    <article className={cardClass} data-testid="booking-card" aria-label={b.listingTitle}>
      <Thumb path={b.photoPath} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-title-md text-foreground">
            <Link href={`/bookings/${b.id}`} className="hover:underline">
              {b.listingTitle}
            </Link>
          </h2>
          <StatusPill tone={status.tone} icon={status.icon}>
            {status.label}
          </StatusPill>
          {b.needsWindows ? (
            <StatusPill tone="warning" icon={CalendarClock}>
              Needs windows
            </StatusPill>
          ) : null}
          <MoneyFlagPills flags={b.moneyFlags} role="renter" />
        </div>
        <p className="text-body-md text-muted-foreground">
          {formatDateSpan(b.startDate, b.endDate)} · {units}
          {b.publicCode ? ` · ${b.publicCode}` : ""}
        </p>
        <p className="text-body-md text-muted-foreground"><HandoffSummary handoff={b.handoff} windows={b.windows} /></p>
        <p className="text-label-lg text-foreground tabular-nums">Total {formatCents(b.totalCents)}</p>
        {next ? <p className="text-body-md text-foreground">{next}</p> : null}
        {b.status === "pending_payment" && b.expiresAt ? (
          <p className="text-body-sm text-muted-foreground">
            <LocalTime iso={b.expiresAt} prefix="Held until " />
          </p>
        ) : null}
        {b.nextAction === "continue_payment" ? (
          <PendingActions bookingId={b.id} canCancel={!b.isAuction} />
        ) : null}
        {(b.status === "confirmed" || b.status === "ready") && b.nextAction === "prepare_handoff" ? (
          <p className="text-body-sm text-muted-foreground">
            {b.isAuction ? "Need to cancel? Contact support." : "Need to cancel? Open the booking."}
          </p>
        ) : null}
        <Link href={`/bookings/${b.id}`} className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline">
          {b.needsWindows ? "Choose windows" : ["ready", "in_progress", "return_due", "overdue", "owner_review", "unresolved"].includes(b.status) ? "Open handoff" : "View details"}
        </Link>
      </div>
    </article>
  );
}

export function BidCard({ bid }: { bid: RenterBid }) {
  const state = BID_STATE[bid.state];
  return (
    <article className={cardClass} data-testid="bid-card" aria-label={bid.listingTitle}>
      <Thumb path={bid.photoPath} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-title-md text-foreground">{bid.listingTitle}</h2>
          <StatusPill tone={state.tone} icon={state.icon}>
            {state.label}
          </StatusPill>
        </div>
        <p className="text-body-md text-muted-foreground tabular-nums">
          Your top bid {bid.myBestCents === null ? "n/a" : formatCents(bid.myBestCents)}
          {bid.highestCents === null ? "" : ` · Highest ${formatCents(bid.highestCents)}`}
        </p>
        <p className="text-body-md text-muted-foreground">
          {bid.paymentDue && bid.offerExpiresAt ? (
            <LocalTime iso={bid.offerExpiresAt} prefix="Pay by " />
          ) : (
            <LocalTime iso={bid.endsAt} prefix="Ends " />
          )}
        </p>
        <Link
          href={`/listings/${bid.listingId}/bid`}
          className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
        >
          {bid.paymentDue ? "Pay now on the bid page" : "Open bid page"}
        </Link>
      </div>
    </article>
  );
}

export function SavedCard({ item }: { item: SavedItem }) {
  return (
    <article className={cardClass} data-testid="saved-card" aria-label={item.title}>
      <Thumb path={item.photoPath} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-title-md text-foreground">
            <Link href={`/listings/${item.listingId}`} className="hover:underline">
              {item.title}
            </Link>
          </h2>
          <StatusPill tone="info" icon={Heart}>
            Saved
          </StatusPill>
        </div>
        <p className="text-body-md text-muted-foreground">
          {[item.area, item.dailyRateCents === null ? null : formatDailyRate(item.dailyRateCents)]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </article>
  );
}
