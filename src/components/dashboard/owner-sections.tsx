import { Banknote, CalendarCheck, CalendarClock, Gavel, LayoutList } from "lucide-react";
import { HandoffSummary } from "@/components/booking/listing-window";
import Link from "next/link";
import { formatDateSpan } from "@/components/booking/format";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import {
  AUCTION_PHASE,
  BOOKING_STATUS,
  LISTING_STATUS,
} from "@/lib/dashboard/format";
import type {
  OwnerAuction,
  OwnerBooking,
  OwnerListing,
  OwnerSummary,
} from "@/lib/dashboard/schema";
import type { ListingMetrics } from "@/lib/payments/owner-data";
import { formatCents } from "@/lib/search/format";
import { Thumb, cardClass } from "./dash-ui";
import { MoneyFlagPills } from "./money-flags";
import { OwnerRowActions } from "./owner-row-actions";

function Stat({
  icon: Icon,
  label,
  value,
  note,
  href,
}: {
  icon: typeof Banknote;
  label: string;
  value: string;
  note?: string;
  href?: string;
}) {
  return (
    <div className="relative flex flex-col gap-1 rounded-lg border border-border bg-card p-4 shadow-card">
      <span className="flex items-center gap-2 text-label-md text-muted-foreground">
        <Icon aria-hidden="true" className="size-4" />
        {label}
      </span>
      <span className="text-headline-md text-foreground tabular-nums" data-testid={`stat-${label}`}>
        {value}
      </span>
      {note ? <span className="text-body-sm text-muted-foreground">{note}</span> : null}
      {href ? (
        <Link href={href} className="text-label-md text-primary underline-offset-4 hover:underline after:absolute after:inset-0">
          View {label.toLowerCase()}
        </Link>
      ) : null}
    </div>
  );
}

export function SummaryCards({ s }: { s: OwnerSummary }) {
  const by = s.listingsByStatus;
  const parts = (
    [
      ["published", by.published],
      ["pending_review", by.pending_review],
      ["paused", by.paused],
      ["closed", by.closed],
      ["draft", by.draft],
      ["archived", by.archived],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${LISTING_STATUS[k].label.toLowerCase()}`);
  const totalListings = Object.values(by).reduce((a, b) => a + b, 0);
  return (
    <section aria-label="Summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat icon={CalendarCheck} label="Upcoming bookings" value={String(s.upcomingBookings)} />
      <Stat
        icon={LayoutList}
        label="Listings"
        value={String(totalListings)}
        note={parts.length ? parts.join(" · ") : "None yet"}
      />
      <Stat icon={Gavel} label="Auctions running" value={String(s.auctionsRunning)} />
      <Stat
        icon={Banknote}
        label="Pending earnings"
        value={formatCents(s.pendingEarningsCents)}
        note={s.earningsNote}
        href="/owner/earnings"
      />
    </section>
  );
}

export function OwnerListingRow({ l, m }: { l: OwnerListing; m?: ListingMetrics | null }) {
  const status = LISTING_STATUS[l.status];
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card shadow-card" data-testid="owner-listing" aria-label={l.title}>
      <Thumb path={l.photoPath} className="h-38 w-full rounded-none sm:h-38 sm:w-full" />
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-title-md text-foreground">
            {l.status !== "draft" && l.status !== "archived" ? (
              <Link href={`/owner/listings/${l.id}`} className="hover:underline">{l.title || "Untitled listing"}</Link>
            ) : l.title || "Untitled listing"}
          </h3>
          <StatusPill tone={status.tone} icon={status.icon}>
            {status.label}
          </StatusPill>
          {l.publicCode ? <span className="font-mono text-body-sm text-muted-foreground">{l.publicCode}</span> : null}
        </div>
        {m ? (
          <div className="flex flex-col gap-1 text-body-md" data-testid="owner-listing-metrics">
            {m.dailyRateCents !== null ? <p className="text-muted-foreground">{formatCents(m.dailyRateCents)}/day</p> : null}
            <p className="text-foreground">
              {m.upcomingCount === 0 ? "No upcoming bookings" : `${m.upcomingCount} upcoming ${m.upcomingCount === 1 ? "booking" : "bookings"}`}
            </p>
            <p className="text-body-sm text-muted-foreground">{formatCents(m.paidOutCents)} paid out</p>
          </div>
        ) : null}
        {l.status === "closed" ? (
          <p className="text-body-md text-muted-foreground">
            This listing closed. Reopen it for another window with the same details. Existing bookings aren&apos;t affected.
          </p>
        ) : null}
        {l.reviewNote && l.status === "draft" ? (
          <p className="text-body-md text-muted-foreground">Review note: {l.reviewNote}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          {l.status !== "archived" ? (
            <Button asChild size="sm" variant="tonal">
              <Link href={`/owner/listings/${l.id}/edit`} aria-label={`Edit ${l.title}`}>
                Edit
              </Link>
            </Button>
          ) : null}
          {l.status === "published" && !l.biddingEnabled ? (
            <Link
              href={`/owner/listings/${l.id}/bidding`}
              className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
            >
              Open dates for bids
            </Link>
          ) : null}
          {l.status === "published" ? (
            <Link href={`/listings/${l.id}`} className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline">
              View listing
            </Link>
          ) : null}
        </div>
        <OwnerRowActions id={l.id} title={l.title} status={l.status} />
      </div>
    </article>
  );
}

export function OwnerBookingRow({ b }: { b: OwnerBooking }) {
  const status = BOOKING_STATUS[b.status];
  const units = `${b.quantity} ${b.quantity === 1 ? "unit" : "units"}`;
  return (
    <article className={cardClass} data-testid="owner-booking" aria-label={`${b.listingTitle}, ${b.renterName}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-title-md text-foreground">{b.listingTitle}</h3>
          <StatusPill tone={status.tone} icon={status.icon}>
            {status.label}
          </StatusPill>
          {b.needsWindows ? (
            <StatusPill tone="warning" icon={CalendarClock}>
              Waiting for renter&apos;s windows
            </StatusPill>
          ) : null}
          <MoneyFlagPills flags={b.moneyFlags} role="owner" />
        </div>
        <p className="text-body-md text-foreground">Renter: {b.renterName}</p>
        <p className="text-body-md text-muted-foreground">
          {formatDateSpan(b.startDate, b.endDate)} · {units}
          {b.publicCode ? ` · ${b.publicCode}` : ""}
        </p>
        <p className="text-body-md text-muted-foreground"><HandoffSummary handoff={b.handoff} windows={b.windows} /></p>
        {["confirmed", "ready", "in_progress", "return_due", "overdue", "owner_review", "unresolved"].includes(b.status) ? (
          <Link
            href={`/bookings/${b.id}`}
            className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
          >
            Open handoff
          </Link>
        ) : null}
      </div>
    </article>
  );
}

export function OwnerAuctionRow({ a }: { a: OwnerAuction }) {
  const phase = AUCTION_PHASE[a.phase] ?? AUCTION_PHASE.ended!;
  return (
    <article className={cardClass} data-testid="owner-auction" aria-label={a.listingTitle}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-title-md text-foreground">{a.listingTitle}</h3>
          <StatusPill tone={phase.tone} icon={phase.icon}>
            {phase.label}
          </StatusPill>
          {a.publicCode ? <span className="font-mono text-body-sm text-muted-foreground">{a.publicCode}</span> : null}
        </div>
        <p className="text-body-md text-foreground tabular-nums">
          {a.currentBidCents === null
            ? `No bids yet · starts at ${formatCents(a.startingPriceCents)}`
            : `Current bid ${formatCents(a.currentBidCents)} · ${a.bidCount} ${a.bidCount === 1 ? "bid" : "bids"}`}
        </p>
        <p className="text-body-md text-muted-foreground">
          <LocalTime iso={a.phase === "scheduled" ? a.startsAt : a.endsAt} prefix={a.phase === "scheduled" ? "Starts " : "Ends "} />
        </p>
        <Link
          href={`/listings/${a.listingId}/bid`}
          className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
        >
          Open auction
        </Link>
      </div>
    </article>
  );
}
