import { Gavel } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LiveBiddingView } from "@/components/auction/live-bidding-view";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { getAuctionState, getListingAuctions } from "@/lib/auctions/service";
import { getListingDetail, ownerDisplayName } from "@/lib/listing/detail";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const listing = await getListingDetail(id);
  return {
    title: listing ? `Live bidding · ${listing.title}` : "Live bidding",
    robots: { index: false },
  };
}

function NoAuction({ listingId, title, description }: { listingId: string; title: string; description: string }) {
  return (
    <PageContainer className="py-10">
      <EmptyState
        icon={Gavel}
        title={title}
        description={description}
        action={
          <Button asChild variant="secondary">
            <Link href={`/listings/${encodeURIComponent(listingId)}`}>Back to the listing</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}

/**
 * Live bidding (screen 06). Public to watch; bidding needs a signed-in, onboarded account. The
 * first state is rendered on the server; the client keeps it live (Realtime + refetch).
 */
export default async function LiveBiddingPage({ params }: Props) {
  const { id } = await params;
  const listing = await getListingDetail(id);
  if (!listing) notFound();
  if (listing.status === "closed") {
    return (
      <NoAuction
        listingId={listing.id}
        title="This listing isn't available"
        description="Its listing period has ended, so there's no bidding right now."
      />
    );
  }

  const client = await getSupabaseServerClient();
  if (!client) {
    return (
      <NoAuction
        listingId={listing.id}
        title="Bidding is unavailable"
        description="We can't reach live bidding right now. Try again in a moment."
      />
    );
  }
  const {
    data: { user },
  } = await client.auth.getUser();
  const { auctions } = await getListingAuctions(client, [listing.id]);
  const current = auctions[0];
  const state = current ? await getAuctionState(client, current.auctionId) : null;
  if (!state) {
    return (
      <NoAuction
        listingId={listing.id}
        title="No live bidding right now"
        description="This listing has no auction at the moment. You can still book it at its daily rate."
      />
    );
  }

  let onboarded = false;
  if (user) {
    const { data: profile } = await client
      .from("profiles")
      .select("onboarding_completed_at")
      .eq("id", user.id)
      .maybeSingle();
    onboarded = Boolean(profile?.onboarding_completed_at);
  }

  return (
    <PageContainer className="py-6 lg:py-8">
      <LiveBiddingView
        listing={{
          id: listing.id,
          title: listing.title,
          area: listing.area,
          photoPath: listing.photos[0]?.path ?? null,
          ownerName: listing.owner ? ownerDisplayName(listing.owner) : null,
        }}
        initial={state}
        auth={{ signedIn: Boolean(user), onboarded }}
      />
    </PageContainer>
  );
}
