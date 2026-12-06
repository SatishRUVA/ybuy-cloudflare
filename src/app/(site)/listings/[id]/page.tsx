import { CalendarClock, CalendarX2, Gavel, Hand, MapPin, Zap } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { BookingCard } from "@/components/listing/booking-card";
import { BidDatesCard } from "@/components/listing/bid-dates-card";
import { ListingGallery } from "@/components/listing/gallery";
import { ListingTabs } from "@/components/listing/listing-tabs";
import { OwnerCard } from "@/components/listing/owner-card";
import { Banner } from "@/components/ui/banner";
import { StatusPill } from "@/components/ui/status-pill";
import { Button } from "@/components/ui/button";
import {
  absolutePhotoUrl,
  getListingDetail,
  ownerDisplayName,
  type ListingDetail,
} from "@/lib/listing/detail";
import { getListingReviews } from "@/lib/reviews/service";
import { formatDailyRate } from "@/lib/search/format";


/**
 * Listing detail (screen 03), rendered with ISR: the first request renders the page, then
 * Vercel serves it from its ISR cache for an hour, so crawlers get
 * full HTML and most visits cost almost no function time. Prices in the booking card always come
 * live from POST /api/quote, so a cached page never shows a stale total.
 */
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ id: string }> };

const fromLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function summary(listing: ListingDetail): string {
  const lead = [formatDailyRate(listing.dailyRateCents), listing.area].filter(Boolean).join(" · ");
  const text = listing.description.replace(/\s+/g, " ").trim();
  const body = text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
  return body ? `${lead}. ${body}` : `Rent ${listing.title} for ${lead} on YBuy.`;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const listing = await getListingDetail(id);
  if (!listing || listing.status === "closed") {
    return { title: listing ? `${listing.title} (closed)` : "Listing not available", robots: { index: false } };
  }

  const description = summary(listing);
  const image = listing.photos[0] ? absolutePhotoUrl(listing.photos[0].path) : null;
  const images = image
    ? [{ url: image, width: 1280, alt: listing.photos[0]?.alt ?? listing.title }]
    : undefined;
  return {
    title: listing.title,
    description,
    alternates: { canonical: `/listings/${listing.id}` },
    openGraph: {
      type: "website",
      siteName: "YBuy",
      title: listing.title,
      description,
      url: `/listings/${listing.id}`,
      images,
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title: listing.title,
      description,
      images,
    },
  };
}

/** schema.org Product with a per-day rental offer. No ratings until reviews exist. */
function structuredData(listing: ListingDetail) {
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const url = `${site.replace(/\/+$/, "")}/listings/${listing.id}`;
  const price = (listing.dailyRateCents / 100).toFixed(2);
  const images = listing.photos.map((p) => absolutePhotoUrl(p.path)).filter(Boolean);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: listing.title,
    description: listing.description || undefined,
    url,
    image: images.length ? images : undefined,
    category: listing.category?.name,
    offers: {
      "@type": "Offer",
      url,
      price,
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
      businessFunction: "http://purl.org/goodrelations/v1#LeaseOut",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price,
        priceCurrency: "USD",
        unitCode: "DAY",
        referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "DAY" },
      },
      areaServed: listing.area ?? undefined,
    },
  };
}

export default async function ListingPage({ params }: Props) {
  const { id } = await params;
  const listing = await getListingDetail(id);
  if (!listing) notFound();
  const reviews = await getListingReviews(id);
  const closed = listing.status === "closed";
  const today = new Date().toISOString().slice(0, 10);
  const availableFrom = !closed && listing.opensOn && listing.opensOn > today ? listing.opensOn : null;

  // `<` is escaped so listing text can never close the script tag.
  const jsonLd = JSON.stringify(structuredData(listing)).replace(/</g, "\\u003c");

  return (
    <PageContainer className="py-6 lg:py-8">
      {closed ? null : <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />}
      <nav aria-label="Breadcrumb" className="mb-4 text-body-md text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link href="/search" className="underline-offset-4 hover:underline">
              Search
            </Link>
          </li>
          {listing.category ? (
            <>
              <li aria-hidden="true">/</li>
              <li>
                <Link
                  href={`/search?cat=${encodeURIComponent(listing.category.slug)}`}
                  className="underline-offset-4 hover:underline"
                >
                  {listing.category.name}
                </Link>
              </li>
            </>
          ) : null}
        </ol>
      </nav>

      <div className="grid gap-8 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <ListingGallery title={listing.title} photos={listing.photos} />
          <header className="flex flex-col gap-2">
            <h1 className="text-headline-lg text-foreground">{listing.title}</h1>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-md text-muted-foreground">
              <span className="flex items-center gap-1">
                <MapPin aria-hidden="true" className="size-4" />
                {listing.area ?? "Location on request"}
                <span>· approximate location</span>
              </span>
              {closed ? (
                <StatusPill tone="neutral" icon={CalendarX2}>
                  Not available
                </StatusPill>
              ) : null}
              {availableFrom ? (
                <StatusPill tone="info" icon={CalendarClock}>
                  Available from {fromLabel(availableFrom)}
                </StatusPill>
              ) : null}
              {!closed && listing.biddingEnabled ? (
                <StatusPill tone="warning" icon={Gavel}>
                  Open for bids
                </StatusPill>
              ) : null}
              {!closed ? (
                <StatusPill tone="info" icon={listing.bookingMode === "request" ? Hand : Zap}>
                  {listing.bookingMode === "request" ? "Request to book" : "Instant book"}
                </StatusPill>
              ) : null}
            </p>
            {closed ? (
              <Banner
                tone="info"
                title="This listing isn't available right now"
                description="The owner's listing period has ended, so it can't be booked or bid on. Existing bookings aren't affected."
                action={
                  <Button asChild variant="secondary" size="sm">
                    <Link href={listing.category ? `/search?cat=${encodeURIComponent(listing.category.slug)}` : "/search"}>
                      Find something similar
                    </Link>
                  </Button>
                }
              />
            ) : null}
            {!closed && listing.biddingEnabled ? <BidDatesCard listingId={listing.id} /> : null}
          </header>
          {listing.owner ? <OwnerCard owner={listing.owner} ownerId={reviews.ownerId} rating={reviews.owner} /> : null}
          <ListingTabs listing={listing} reviews={reviews} />
        </div>
        {closed ? null : (
        <aside aria-label="Booking" className="lg:sticky lg:top-24 lg:self-start">
          <BookingCard
            listingId={listing.id}
            bookingMode={listing.bookingMode}
            dailyRateCents={listing.dailyRateCents}
            totalUnits={listing.totalUnits}
            pickupArea={listing.handoff.pickupArea}
            deliveryEnabled={listing.handoff.deliveryEnabled}
            tripFeeCents={listing.handoff.tripFeeCents}
            discountTiers={listing.discountTiers}
            ratingAverage={reviews.average}
            ratingCount={reviews.count}
            ownerName={listing.owner ? ownerDisplayName(listing.owner) : undefined}
            blockedRanges={listing.blockedRanges}
            maxRentalDays={listing.maxRentalDays}
            availableFrom={availableFrom}
          />
        </aside>
        )}
      </div>
    </PageContainer>
  );
}
