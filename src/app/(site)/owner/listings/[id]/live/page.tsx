import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { LiveScreen } from "@/components/owner/live-screen";
import { getWizardConfig, loadOwnerBidding, loadWizard, todayFor } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Your listing", robots: { index: false } };
export const dynamic = "force-dynamic";

/** The screen an owner lands on after publishing: Live or In review, plus what to do next. */
export default async function OwnerLivePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ new?: string }>;
}) {
  const [{ id }, { new: isNew }] = await Promise.all([params, searchParams]);
  const db = await getSupabaseServerClient();
  if (!db) notFound();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(signInUrl(`/owner/listings/${id}/live`));
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();

  const [data, config, auction] = await Promise.all([
    loadWizard(db, user.id, id),
    getWizardConfig(db, user.id),
    loadOwnerBidding(db, id),
  ]);
  if (!data || data.status === "archived") notFound();
  if (data.status === "draft") redirect(`/owner/listings/${id}/edit`);

  return (
    <PageContainer className="py-6 lg:py-10">
      <LiveScreen data={data} config={config} today={todayFor(data.timezone)} auction={auction} celebrate={isNew === "1"} />
    </PageContainer>
  );
}
