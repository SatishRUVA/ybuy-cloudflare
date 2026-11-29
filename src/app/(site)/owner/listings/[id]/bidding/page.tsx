import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { BiddingView } from "@/components/owner/bidding-view";
import { getWizardConfig, loadOwnerBidding, loadWizard, todayFor } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Open dates for bids", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Owner bidding screen. Only live listings can open bids; anything else goes back to the listing. */
export default async function OwnerBiddingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await getSupabaseServerClient();
  if (!db) notFound();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(signInUrl(`/owner/listings/${id}/bidding`));
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();

  const [data, config, auction] = await Promise.all([
    loadWizard(db, user.id, id),
    getWizardConfig(db, user.id),
    loadOwnerBidding(db, id),
  ]);
  if (!data || data.status === "archived") notFound();
  if (data.status !== "published" || !data.pricing || !data.window) redirect(`/owner/listings/${id}/live`);

  return (
    <PageContainer className="py-6 lg:py-10">
      <BiddingView data={data} config={config} today={todayFor(data.timezone)} auction={auction} />
    </PageContainer>
  );
}
