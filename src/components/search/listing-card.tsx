"use client";

import { Gavel, Star, Truck } from "lucide-react";
import Link from "next/link";
import { motion } from "motion/react";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { StatusPill } from "@/components/ui/status-pill";
import type { ListingAuction } from "@/lib/auctions/schema";
import { formatCardTimeLeft } from "@/lib/auctions/view";
import { useNow } from "@/lib/queries/use-auction";
import { formatDailyRate, formatDistance, formatMoney } from "@/lib/search/format";
import type { SearchResult } from "@/lib/search/service";
import { soft, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";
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
    <p className="flex items-center gap-x-2 truncate whitespace-nowrap text-label-md text-foreground" data-testid="live-bid">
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
  compact = false,
}: {
  listing: SearchResult;
  saved: boolean;
  onToggleSaved: () => void;
  priority?: boolean;
  /** Current auction for bidding listings (live cards). */
  auction?: ListingAuction | undefined;
  clockOffsetMs?: number;
  compact?: boolean;
}) {
  const reducedMotion = useReducedMotionPreference();
  const bidding = Boolean(auction && (auction.phase === "live" || auction.phase === "scheduled"));
  const href = bidding ? `/listings/${listing.id}/bid` : `/listings/${listing.id}`;
  const handoff = bidding
    ? "Pickup only"
    : listing.deliveryEnabled && listing.tripFeeCents !== null
      ? `Pickup or delivery from ${formatMoney(listing.tripFeeCents)}`
      : "Free pickup";
  return (
    <motion.article
      initial="rest"
      variants={{ rest: { y: 0 }, hover: { y: -4 } }}
      whileHover={reducedMotion ? undefined : "hover"}
      transition={soft}
      className="relative flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card shadow-card"
    >
      <div className={cn("relative w-full bg-surface-high", compact ? "h-38" : "aspect-4/3")}>
        <motion.div
          variants={{ rest: { scale: 1 }, hover: { scale: 1.04 } }}
          transition={soft}
          className="absolute inset-0"
        >
          <ImageWithFallback
            src={listing.photoPath}
            alt=""
            fill
            sizes="(min-width: 80rem) 280px, (min-width: 40rem) 45vw, 100vw"
            priority={priority}
            className="object-cover"
          />
        </motion.div>
        {/* At most one badge: bidding wins over delivery. */}
        {bidding || listing.biddingEnabled ? (
          <StatusPill tone="warning" icon={Gavel} className="absolute top-3 left-3">
            Bidding
          </StatusPill>
        ) : listing.deliveryEnabled ? (
          <StatusPill tone="info" icon={Truck} className="absolute top-3 left-3">
            Delivery
          </StatusPill>
        ) : null}
        <HeartButton
          title={listing.title}
          saved={saved}
          onToggle={onToggleSaved}
          className="absolute top-2 right-2 z-10"
        />
      </div>
      <div className="flex flex-1 flex-col gap-1 p-4">
        {/* Two lines are always reserved for the title so every card lines up. */}
        <h3 className="line-clamp-2 min-h-[2lh] text-title-md text-foreground">
          <Link href={href} className="after:absolute after:inset-0">
            {listing.title}
          </Link>
        </h3>
        {compact ? (
          bidding || listing.area ? (
            <p className="truncate text-body-md text-muted-foreground">
              {bidding ? handoff : null}{bidding && listing.area ? " · " : null}{listing.area}
            </p>
          ) : null
        ) : (
          <p className="truncate text-body-md text-muted-foreground">
            {handoff}{listing.area ? ` · ${listing.area}` : ""}
          </p>
        )}
        {/* Status slot: the live bid or the opening date, with the same height when empty. */}
        <div className="min-h-6">
          {bidding && auction ? (
            <LiveBid auction={auction} offsetMs={clockOffsetMs} />
          ) : listing.availableFrom ? (
            <p className="truncate text-label-md text-foreground" data-testid="available-from">
              Available from {formatOpenDate(listing.availableFrom)}
            </p>
          ) : null}
        </div>
        <div className="mt-auto flex items-end justify-between gap-2 border-t border-border pt-3">
          <p className="flex min-w-0 items-center gap-1 truncate text-label-md text-muted-foreground">
            {listing.distanceMeters !== null ? (
              <>
                <span>{formatDistance(listing.distanceMeters)}</span>
                {!compact || (listing.ratingAvg != null && listing.ratingCount) ? <span aria-hidden="true">·</span> : null}
              </>
            ) : null}
            {!compact || (listing.ratingAvg != null && listing.ratingCount) ? (
              <><Star aria-hidden="true" className="size-4 shrink-0" /><span className="truncate">{listing.ratingAvg != null && listing.ratingCount ? `${listing.ratingAvg.toFixed(1)} (${listing.ratingCount})` : "No reviews yet"}</span></>
            ) : null}
          </p>
          <p className="shrink-0 text-price-md text-foreground">{formatDailyRate(listing.dailyRateCents)}</p>
        </div>
      </div>
    </motion.article>
  );
}
