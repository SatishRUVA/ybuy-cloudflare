import { CalendarCheck } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { ReviewItems } from "@/components/reviews/review-list";
import type { ReviewList } from "@/lib/reviews/schema";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ListingDetail } from "@/lib/listing/detail";
import type { DateRange } from "@/lib/quote/schema";
import { formatBps, formatDailyRate, formatMoney } from "@/lib/search/format";
import { formatRange } from "./format-range";

function Specs({ listing }: { listing: ListingDetail }) {
  const { handoff } = listing;
  const rows: [string, string][] = [
    ["Category", listing.category?.name ?? "Uncategorised"],
    ["Daily rate", formatDailyRate(listing.dailyRateCents)],
    ["Units available", String(listing.totalUnits)],
    ["Pickup", `Free · ${handoff.pickupArea}`],
    [
      "Delivery",
      handoff.deliveryEnabled && handoff.tripFeeCents !== null
        ? `From ${formatMoney(handoff.tripFeeCents)}${
            handoff.deliveryRadiusMiles !== null
              ? ` · within ${handoff.deliveryRadiusMiles} mi`
              : ""
          }`
        : "Not offered",
    ],
    [
      "Setup",
      handoff.installationOffered && handoff.installationFeeCents !== null
        ? `Offered · ${formatMoney(handoff.installationFeeCents)}`
        : "Not offered",
    ],
    [
      "Multi-day discounts",
      listing.discountTiers.length > 0
        ? listing.discountTiers
            .map((t) => `${formatBps(t.percentOffBps)} off ${t.minDays}+ days`)
            .join(" · ")
        : "None",
    ],
    ["Live bidding", listing.biddingEnabled ? "Available" : "Not available"],
  ];
  return (
    <dl className="divide-y divide-border rounded-lg border border-border bg-card">
      {rows.map(([k, v]) => (
        <div key={k} className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:justify-between">
          <dt className="text-label-md text-muted-foreground">{k}</dt>
          <dd className="text-body-md text-foreground sm:text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Availability({ ranges }: { ranges: DateRange[] }) {
  if (ranges.length === 0) {
    return (
      <EmptyState
        icon={CalendarCheck}
        title="Open on upcoming dates"
        description="Pick your dates in the booking card to confirm."
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-body-md text-muted-foreground">Not available on these dates:</p>
      <ul className="flex flex-col gap-2">
        {ranges.map((r) => (
          <li
            key={`${r.startsOn}-${r.endsOn}`}
            className="rounded-md border border-border bg-card px-4 py-2 text-body-md text-foreground"
          >
            {formatRange(r)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Similar({ items }: { items: ListingDetail["similar"] }) {
  if (items.length === 0) {
    return <p className="text-body-md text-muted-foreground">No similar listings nearby yet.</p>;
  }
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {items.map((s) => (
        <li key={s.id} className="relative overflow-hidden rounded-lg border border-border bg-card">
          <div className="relative aspect-4/3 bg-surface-high">
            <ImageWithFallback
              src={s.photoPath}
              alt=""
              fill
              sizes="200px"
              className="object-cover"
            />
          </div>
          <div className="flex flex-col gap-0.5 p-3">
            <Link
              href={`/listings/${s.id}`}
              className="text-title-md text-foreground after:absolute after:inset-0"
            >
              {s.title}
            </Link>
            <p className="text-body-md text-muted-foreground">
              {formatDailyRate(s.dailyRateCents)}
              {s.area ? ` · ${s.area}` : ""}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Overview · Specifications · Availability · Reviews · Similar. */
export function ListingTabs({ listing, reviews }: { listing: ListingDetail; reviews: ReviewList }) {
  return (
    <Tabs defaultValue="overview">
      <TabsList aria-label="Listing details">
        <TabsTrigger value="overview">Overview</TabsTrigger>
        <TabsTrigger value="specs">Specifications</TabsTrigger>
        <TabsTrigger value="availability">Availability</TabsTrigger>
        <TabsTrigger value="reviews">Reviews</TabsTrigger>
        <TabsTrigger value="similar">Similar</TabsTrigger>
      </TabsList>
      <TabsContent value="overview">
        {listing.description ? (
          <p className="text-body-lg whitespace-pre-line text-foreground">{listing.description}</p>
        ) : (
          <p className="text-body-md text-muted-foreground">
            The owner hasn&apos;t added a description.
          </p>
        )}
      </TabsContent>
      <TabsContent value="specs">
        <Specs listing={listing} />
      </TabsContent>
      <TabsContent value="availability">
        <Availability ranges={listing.blockedRanges} />
      </TabsContent>
      <TabsContent value="reviews">
        <ReviewItems reviews={reviews} />
      </TabsContent>
      <TabsContent value="similar">
        <Similar items={listing.similar} />
      </TabsContent>
    </Tabs>
  );
}
