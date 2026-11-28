import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { WishlistView } from "@/components/search/wishlist-view";
import { signInUrl } from "@/lib/auth/redirect";
import { getSavedCards } from "@/lib/search/saved";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Wishlist", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function WishlistPage() {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/wishlist"));
  const cards = await getSavedCards(db);
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <h1 className="text-headline-md text-foreground">Wishlist</h1>
      <Suspense fallback={null}>
        <WishlistView cards={cards} />
      </Suspense>
    </PageContainer>
  );
}
