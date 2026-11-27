import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NotificationCenter } from "@/components/messaging/notification-list";
import { PageContainer } from "@/components/layout/page-container";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Notifications", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!user) redirect(signInUrl("/notifications"));
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <h1 className="text-headline-md text-foreground">Notifications</h1>
      <NotificationCenter />
    </PageContainer>
  );
}
