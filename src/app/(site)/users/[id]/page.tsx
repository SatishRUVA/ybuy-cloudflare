import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageContainer } from "@/components/layout/page-container";
import { RatingSummary, ReviewItems } from "@/components/reviews/review-list";
import { Avatar } from "@/components/ui/avatar";
import { ownerAvatarUrl } from "@/lib/listing/detail";
import { getPublicProfile, listReviews } from "@/lib/reviews/service";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

export const metadata: Metadata = { title: "Member profile" };
export const revalidate = 600;
export function generateStaticParams() {
  return [];
}

/** Public profile: first name + last initial, city, member since, and ratings kept per role. */
export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = getSupabaseAnonClient();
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
