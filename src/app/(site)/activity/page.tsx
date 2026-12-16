import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ActivityOverview } from "@/components/dashboard/activity-overview";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { PageContainer } from "@/components/layout/page-container";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Activity", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const params = await searchParams;
  if (params.tab || params.page) {
    const query = new URLSearchParams();
    if (params.tab) query.set("tab", params.tab);
    if (params.page) query.set("page", params.page);
    redirect(`/activity/bookings?${query}`);
  }
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/activity"));

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <header>
        <h1 className="text-headline-lg text-foreground">Activity</h1>
        <p className="text-body-md text-muted-foreground">Everything you&apos;re renting and lending, in one place.</p>
      </header>
      <ActivityNav current="overview" />
      <ActivityOverview />
    </PageContainer>
  );
}
