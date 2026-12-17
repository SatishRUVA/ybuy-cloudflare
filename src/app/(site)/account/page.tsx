import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountView } from "@/components/account/account-view";
import { PageContainer } from "@/components/layout/page-container";
import { loadSupportAboutYou } from "@/lib/help/about-you";
import { safeNextPath, signInUrl } from "@/lib/auth/redirect";
import { getPayoutAccount } from "@/lib/payments/connect";
import { getPaidReceiptPage } from "@/lib/receipt/service";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Account settings", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; receiptsPage?: string; section?: string }>;
}) {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!user) redirect(signInUrl("/account"));
  if (!db) throw new Error("Account service unavailable");
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error("Connect service unavailable");
  const providers = [...new Set((user.identities ?? []).map((i) => i.provider))];
  const query = await searchParams;
  const parsedPage = Number(query.receiptsPage);
  const receiptsPage = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const [receipts, payoutAccount, supportAboutYou] = await Promise.all([
    getPaidReceiptPage(db, receiptsPage),
    getPayoutAccount(admin, user.id),
    loadSupportAboutYou(db),
  ]);
  const next = safeNextPath(query.next, "");
  return (
    <PageContainer className="flex flex-col gap-8 py-8">
      <h1 className={`${query.section ? "sr-only md:not-sr-only" : ""} text-headline-lg text-foreground`}>Account</h1>
      <AccountView
        email={user.email ?? null}
        providers={providers}
        returnTo={next}
        receipts={receipts}
        payoutAccount={payoutAccount}
        supportAboutYou={supportAboutYou}
        section={query.section ?? (query.receiptsPage ? "receipts" : undefined)}
      />
    </PageContainer>
  );
}
