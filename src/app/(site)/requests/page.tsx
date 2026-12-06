import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { RequestsView } from "@/components/requests/requests-view";
import { BookingRequests } from "@/components/owner/booking-requests";
import { signInUrl } from "@/lib/auth/redirect";
import { getOwnerBookingRequests } from "@/lib/dashboard/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Requests", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Item requests: renters post what they need; owners nearby answer with one of their listings. */
export default async function RequestsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/requests"));
  // RLS limits this to the caller's own listings.
  const { data } = await db
    .from("listings")
    .select("id,title")
    .eq("owner_id", user.id)
    .eq("status", "published")
    .order("title")
    .limit(100);
  const listings = ((data ?? []) as { id: string; title: string }[]).map((l) => ({ id: l.id, title: l.title }));
  const bookingRequests = await getOwnerBookingRequests(db);
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <div>
        <h1 className="text-headline-md text-foreground">Requests</h1>
        <p className="text-body-md text-muted-foreground">
          Can&apos;t find something? Ask your neighbours. Own something others need? Reply with a listing.
        </p>
      </div>
      <BookingRequests data={bookingRequests} />
      <RequestsView listings={listings} initialTab={sp.tab === "mine" ? "mine" : "nearby"} />
    </PageContainer>
  );
}
