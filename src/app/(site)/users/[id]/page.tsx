import type { Metadata } from "next";
import { BadgeCheck } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageContainer } from "@/components/layout/page-container";
import { RatingSummary, ReviewItems } from "@/components/reviews/review-list";
import { ProfileActions } from "@/components/safety/profile-actions";
import { Avatar } from "@/components/ui/avatar";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { StatusPill } from "@/components/ui/status-pill";
import { ownerAvatarUrl } from "@/lib/listing/detail";
import { getPublicProfile, listReviews } from "@/lib/reviews/service";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { formatDailyRate } from "@/lib/search/format";

export const metadata: Metadata = { title: "Member profile" };
export const dynamic = "force-dynamic";
export function generateStaticParams() {
  return [];
}

/** Public profile: first name + last initial, city, member since, and ratings kept per role. */
export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = (await getSupabaseServerClient()) ?? getSupabaseAnonClient();
  if (!db) notFound();
  const profile = await getPublicProfile(db, id);
  if (!profile) notFound();
  const [asOwner, asRenter] = await Promise.all([listReviews(db, "owner", id, 10), listReviews(db, "renter", id, 10)]);
  const name = `${profile.firstName ?? "Member"}${profile.lastInitial ? ` ${profile.lastInitial}.` : ""}`;
  return (
    <PageContainer className="flex flex-col gap-8 py-8">
      <header className="flex items-center gap-4">
        <Avatar name={name} src={ownerAvatarUrl(profile.avatarPath)} size="lg" decorative />
        <div>
          <h1 className="text-headline-md text-foreground">{name}</h1>
          <p className="text-body-md text-muted-foreground">
            {profile.city ? `${profile.city} · ` : ""}Member since {new Date(profile.memberSince).getUTCFullYear()}
          </p>
        </div>
      </header>
      {profile.emailVerified ? <div><StatusPill tone="success" icon={BadgeCheck}>Email verified</StatusPill></div> : null}
      <ProfileActions userId={id} name={name} />
      <section aria-labelledby="live-listings" className="flex flex-col gap-3">
        <h2 id="live-listings" className="text-title-lg text-foreground">Live listings</h2>
        {profile.liveListings.length === 0 ? <p className="text-body-md text-muted-foreground">No live listings to show.</p> : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {profile.liveListings.map((listing) => (
              <article key={listing.id} className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="relative aspect-4/3"><ImageWithFallback src={listing.photoPath} alt="" fill sizes="(min-width: 64rem) 33vw, 100vw" className="object-cover" /></div>
                <div className="flex flex-col gap-1 p-4">
                  <h3 className="text-title-md"><Link className="inline-flex min-h-11 items-center text-primary hover:underline" href={`/listings/${listing.id}`}>{listing.title}</Link></h3>
                  {listing.area ? <p className="text-body-md text-muted-foreground">{listing.area}</p> : null}
                  <p className="text-price-md text-foreground">{formatDailyRate(listing.dailyRateCents)}</p>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
      <section aria-labelledby="as-owner" className="flex flex-col gap-3">
        <h2 id="as-owner" className="text-title-lg text-foreground">
          As an owner
        </h2>
        <p className="text-body-md text-muted-foreground">
          <RatingSummary average={profile.owner?.average ?? null} count={profile.owner?.count ?? 0} />
        </p>
        <ReviewItems reviews={asOwner} />
      </section>
      <section aria-labelledby="as-renter" className="flex flex-col gap-3">
        <h2 id="as-renter" className="text-title-lg text-foreground">
          As a renter
        </h2>
        <p className="text-body-md text-muted-foreground">
          <RatingSummary average={profile.renter?.average ?? null} count={profile.renter?.count ?? 0} />
        </p>
        <ReviewItems reviews={asRenter} />
      </section>
    </PageContainer>
  );
}
