import { MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { CountBadge } from "@/components/ui/count-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { signInUrl } from "@/lib/auth/redirect";
import { listThreads } from "@/lib/messaging/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Messages", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Inbox: one thread per booking. */
export default async function MessagesPage() {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/messages"));
  const threads = await listThreads(db).catch(() => []);
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <h1 className="text-headline-md text-foreground">Messages</h1>
      {threads.length === 0 ? (
        <EmptyState
          icon={MessageCircle}
          title="No messages yet"
          description="Message the owner or renter from any paid booking."
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {threads.map((t) => (
            <li key={t.bookingId}>
              <Link
                href={`/bookings/${t.bookingId}/messages`}
                className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-card p-4 hover:border-primary"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="text-title-md text-foreground">{t.listingTitle}</span>
                  <span className="truncate text-body-md text-muted-foreground">
                    {t.otherRole === "owner" ? "Owner" : "Renter"}: {t.lastBody}
                  </span>
                </span>
                {t.unread > 0 ? <CountBadge count={t.unread} /> : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </PageContainer>
  );
}
