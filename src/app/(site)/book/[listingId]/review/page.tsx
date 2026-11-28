import { CalendarClock, Store } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ReviewBookingView } from "@/components/booking/review-view";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { getListingDetail, ownerDisplayName } from "@/lib/listing/detail";
import { HandoffSchema, IsoDate } from "@/lib/quote/schema";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Review your booking", robots: { index: false } };
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ listingId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const Query = z.object({
  start: IsoDate,
  end: IsoDate,
  qty: z.coerce.number().int().min(1).max(999),
  handoff: HandoffSchema.catch("pickup"),
});

function BackToListing({ listingId }: { listingId: string }) {
  return (
    <Button asChild variant="secondary">
      <Link href={`/listings/${encodeURIComponent(listingId)}`}>Back to the listing</Link>
    </Button>
  );
}

/** Booking review (screens 04 + 05). Middleware ensures a signed-in, onboarded user. */
export default async function BookingReviewPage({ params, searchParams }: Props) {
  const { listingId } = await params;
  const listing = await getListingDetail(listingId);
  if (!listing) notFound();

  const sp = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const parsed = Query.safeParse({
    start: first(sp.start),
    end: first(sp.end),
    qty: first(sp.qty),
    handoff: first(sp.handoff),
  });
  if (!parsed.success || parsed.data.end < parsed.data.start) {
    return (
      <PageContainer className="py-10">
        <EmptyState
          icon={CalendarClock}
          title="Pick your dates first"
          description="Choose pickup and return dates on the listing to review your booking."
          action={<BackToListing listingId={listing.id} />}
        />
      </PageContainer>
    );
  }

  // UI state only; create_booking blocks own-listing bookings on the server regardless.
  const client = await getSupabaseServerClient();
  const owns = client
    ? (await client.rpc("viewer_owns_listing", { target: listing.id })).data === true
    : false;
  if (owns) {
    return (
      <PageContainer className="py-10">
        <EmptyState
          icon={Store}
          title="This is your listing"
          description="You can't book your own listing."
          action={<BackToListing listingId={listing.id} />}
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer className="py-6 lg:py-8">
      <ReviewBookingView
        listing={{
          id: listing.id,
          title: listing.title,
          photoPath: listing.photos[0]?.path ?? null,
          pickupArea: listing.handoff.pickupArea,
          ownerName: listing.owner ? ownerDisplayName(listing.owner) : null,
          deliveryEnabled: listing.handoff.deliveryEnabled,
          installationOffered: listing.handoff.installationOffered,
          blockedRanges: listing.blockedRanges,
          maxRentalDays: listing.maxRentalDays,
        }}
        startDate={parsed.data.start}
        endDate={parsed.data.end}
        quantity={parsed.data.qty}
        initialHandoff={parsed.data.handoff}
      />
    </PageContainer>
  );
}
