"use client";

import { Gavel } from "lucide-react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { fetchAuctionState } from "@/lib/api/auctions";
import { useLiveAuctions } from "@/lib/queries/use-auction";
import { queryKeys } from "@/lib/queries/keys";
import { formatDailyRate } from "@/lib/search/format";

const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const day = (iso: string) => dayFmt.format(new Date(`${iso}T00:00:00Z`));
const closesFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The listing page's note about dates that are open for bids: the dates, the current bid, when
 * bidding closes, the Book now price and that these dates are pickup only. Every number comes
 * from the auction state; the page it sits on may be cached, so this reads it live.
 */
export function BidDatesCard({ listingId }: { listingId: string }) {
  const live = useLiveAuctions([listingId]);
  const current = live.data?.auctions[0];
  const active = current && (current.phase === "live" || current.phase === "scheduled");
  const state = useQuery({
    queryKey: queryKeys.auction(current?.auctionId ?? ""),
    queryFn: ({ signal }) => fetchAuctionState(current!.auctionId, signal).then((r) => r.state),
    enabled: Boolean(active),
    staleTime: 10_000,
  });
  const s = state.data;
  if (!active || !s) return null;
  const top = s.highestBidCents ?? null;
  return (
    <section
      aria-label="Dates open for bids"
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4"
      data-testid="bid-dates-card"
    >
      <h2 className="flex items-center gap-2 text-title-md text-foreground">
        <Gavel aria-hidden="true" className="size-5 text-primary" />
        Open for bids: {day(s.startDate)} – {day(s.endDate)}
      </h2>
      <p className="text-body-md text-foreground">
        {top !== null ? `Highest bid ${formatDailyRate(top)}` : `Bids start at ${formatDailyRate(s.startingPriceCents)}`}
        {s.maxBidCents !== null ? ` · Book now ${formatDailyRate(s.maxBidCents)}` : ""}
      </p>
      <p className="text-body-md text-muted-foreground" suppressHydrationWarning>
        Bidding closes {closesFmt.format(new Date(s.endsAt))}. Pickup only on these dates. Other dates book as usual.
      </p>
      <Button asChild variant="tonal" size="sm" className="self-start">
        <Link href={`/listings/${listingId}/bid`}>See live bidding</Link>
      </Button>
    </section>
  );
}
