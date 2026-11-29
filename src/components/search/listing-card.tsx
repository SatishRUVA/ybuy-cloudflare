"use client";

import { Gavel, Star, Store, Truck } from "lucide-react";
import Link from "next/link";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { StatusPill } from "@/components/ui/status-pill";
import type { ListingAuction } from "@/lib/auctions/schema";
import { formatCardTimeLeft } from "@/lib/auctions/view";
import { useNow } from "@/lib/queries/use-auction";
import { formatDailyRate, formatDistance, formatMoney } from "@/lib/search/format";
import type { SearchResult } from "@/lib/search/service";
import { HeartButton } from "./heart-button";

const formatOpenDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Live bid line for a bidding card; time left uses server time (device clock + offset). */
function LiveBid({ auction, offsetMs }: { auction: ListingAuction; offsetMs: number }) {
  const now = useNow(15_000) + offsetMs;
  const live = auction.phase === "live" && Date.parse(auction.endsAt) > now;
  const scheduled = auction.phase === "scheduled";
  if (!live && !scheduled) return null;
  const bid = auction.highestBidCents;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-label-md text-foreground" data-testid="live-bid">
      <span>
        {bid !== null ? "Current bid " : "Starting bid "}
        <span className="text-price-md">{formatDailyRate(bid ?? auction.startingPriceCents)}</span>
      </span>
      <span aria-hidden="true">·</span>
      <span className="text-muted-foreground" suppressHydrationWarning>
        {live
          ? formatCardTimeLeft(Date.parse(auction.endsAt) - now)
          : `Opens in ${formatCardTimeLeft(Date.parse(auction.startsAt) - now).replace(" left", "")}`}
      </span>
    </p>
  );
}

/** Listing card (screen 02). The whole card links to the listing; the heart is a separate control. */
export function ListingCard({
  listing,
  saved,
  onToggleSaved,
  priority = false,
  auction,
  clockOffsetMs = 0,
}: {
  listing: SearchResult;
  saved: boolean;
  onToggleSaved: () => void;
  priority?: boolean;
  /** Current auction for bidding listings (live cards). */
  auction?: ListingAuction | undefined;
  clockOffsetMs?: number;
}) {
  const bidding = auction && (auction.phase === "live" || auction.phase === "scheduled");
  const href = bidding ? `/listings/${listing.id}/bid` : `/listings/${listing.id}`;
  return (
    <article className="relative flex flex-col overflow-hidden rounded-lg border border-border bg-card shadow-card">
      <div className="relative aspect-4/3 w-full bg-surface-high">
        <ImageWithFallback
          src={listing.photoPath}
          alt=""
          fill
          sizes="(min-width: 80rem) 280px, (min-width: 40rem) 45vw, 100vw"
          priority={priority}
          className="object-cover"
        />
        <div className="absolute top-3 left-3 flex flex-wrap gap-2">
          {bidding ? (
            // Auctions are pickup only for now, even if the listing offers delivery for bookings.
            <StatusPill tone="neutral" icon={Store}>
              Pickup only
            </StatusPill>
          ) : listing.deliveryEnabled ? (
            <StatusPill tone="info" icon={Truck}>
              Delivery
            </StatusPill>
          ) : null}
          {listing.biddingEnabled ? (
            <StatusPill tone="warning" icon={Gavel}>
              Bidding
            </StatusPill>
          ) : null}
        </div>
        <HeartButton
          title={listing.title}
          saved={saved}
          onToggle={onToggleSaved}
          className="absolute top-2 right-2 z-10"
        />
      </div>
      <div className="flex flex-1 flex-col gap-1 p-4">
        <h3 className="text-title-md text-foreground">
          <Link href={href} className="after:absolute after:inset-0">
            {listing.title}
          </Link>
        </h3>
        {listing.availableFrom ? (
          <p className="text-label-md text-foreground" data-testid="available-from">
            Available from {formatOpenDate(listing.availableFrom)}
          </p>
        ) : null}
        {auction ? <LiveBid auction={auction} offsetMs={clockOffsetMs} /> : null}
        <p className="text-body-md text-muted-foreground">
          {bidding ? "Pickup only" : "Free pickup"}
          {listing.area ? ` · ${listing.area}` : ""}
          {!bidding && listing.deliveryEnabled && listing.tripFeeCents !== null
            ? ` · Delivery from ${formatMoney(listing.tripFeeCents)}`
            : ""}
        </p>
        <div className="mt-auto flex items-end justify-between gap-2 border-t border-border pt-3">
          <p className="flex items-center gap-1 text-label-md text-muted-foreground">
            {listing.distanceMeters !== null ? (
              <span>{formatDistance(listing.distanceMeters)}</span>
            ) : null}
            <span aria-hidden="true">·</span>
            <Star aria-hidden="true" className="size-4" />
            <span>
              {listing.ratingAvg != null && listing.ratingCount
                ? `${listing.ratingAvg.toFixed(1)} (${listing.ratingCount})`
                : "No reviews yet"}
            </span>
          </p>
          <p className="text-price-md text-foreground">{formatDailyRate(listing.dailyRateCents)}</p>
        </div>
      </div>
    </article>
  );
}
