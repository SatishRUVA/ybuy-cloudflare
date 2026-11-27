import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { BecomeView } from "@/components/owner/become-view";
import { getPayoutState } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Start owning · YBuy", robots: { index: false } };
export const dynamic = "force-dynamic";

type Result = "complete" | "pending" | "error" | null;

/** Where the Connect routes land (return / refresh): payout setup status and next steps. */
export default async function BecomeOwnerPage({
  searchParams,
}: {
  searchParams: Promise<{ connect?: string }>;
}) {
  const { connect } = await searchParams;
  const db = await getSupabaseServerClient();
  if (!db) redirect("/");
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(signInUrl("/owner/become"));
  const [payout, draft] = await Promise.all([
    getPayoutState(db, user.id),
    db
      .from("listings")
      .select("id")
      .eq("owner_id", user.id)
      .eq("status", "draft")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  const result: Result =
    connect === "complete" || connect === "pending" || connect === "error" ? connect : null;
  return (
    <PageContainer className="py-8 lg:py-12">
      <BecomeView
        payout={payout}
        draftId={(draft.data as { id: string } | null)?.id ?? null}
        result={result}
      />
    </PageContainer>
  );
}
