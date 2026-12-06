import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountView } from "@/components/account/account-view";
import { PageContainer } from "@/components/layout/page-container";
import { safeNextPath, signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Account settings", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!user) redirect(signInUrl("/account"));
  const providers = [...new Set((user.identities ?? []).map((i) => i.provider))];
  const next = safeNextPath((await searchParams).next, "");
  return (
    <PageContainer className="flex flex-col gap-8 py-8">
      <h1 className="text-headline-md text-foreground">Account settings</h1>
      <AccountView email={user.email ?? null} providers={providers} returnTo={next} />
    </PageContainer>
  );
}
