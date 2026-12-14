import { ChevronRight, Gavel, LifeBuoy, Plus, ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { signInUrl } from "@/lib/auth/redirect";
import { getRenterCounts } from "@/lib/dashboard/service";
import { getUnread } from "@/lib/messaging/service";
import { PAY_NOW_URL } from "@/lib/payments/pay-now";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Activity", robots: { index: false } };
export const dynamic = "force-dynamic";

const card = "rounded-xl border border-border bg-card p-5 shadow-card";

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

  const [counts, unread, balance] = await Promise.all([
    getRenterCounts(db),
    getUnread(db),
    db.rpc("my_unpaid_balance_cents", {}),
  ]);
  if (balance.error || typeof balance.data !== "number") {
    throw new Error("Unable to load unpaid balance");
  }
  const shortcuts = [
    { href: "/owner/listings/new", label: "List something", icon: Plus },
    { href: "/help", label: "Claims and disputes", icon: ShieldAlert },
    { href: "/help", label: "Support", icon: LifeBuoy },
    { href: "/bids", label: "Live bids", icon: Gavel },
  ];

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <header>
        <h1 className="text-headline-lg text-foreground">Activity</h1>
        <p className="text-body-md text-muted-foreground">Everything you&apos;re renting and lending, in one place.</p>
      </header>
      <ActivityNav current="overview" />
      <section aria-label="Activity summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: "Renting now", value: String(counts.active), href: "/activity/bookings?tab=active" },
          { label: "Lending now", value: "Unavailable", href: "/owner?section=bookings" },
          { label: "Earned this month", value: "Unavailable", href: "/owner/earnings" },
          { label: "Unread messages", value: String(unread.messages), href: "/messages" },
        ].map((stat) => (
          <Link key={stat.label} href={stat.href} className={card}>
            <span className="block text-body-sm text-muted-foreground">{stat.label}</span>
            <span className="block text-headline-md text-foreground tabular-nums">{stat.value}</span>
          </Link>
        ))}
      </section>
      <section className={card}>
        <h2 className="text-title-lg text-foreground">Needs you</h2>
        {balance.data > 0 ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border py-4">
            <span className="rounded-full bg-selected px-3 py-1 text-label-md text-selected-foreground">Now</span>
            <div className="min-w-0 flex-1">
              <p className="text-title-md text-foreground">Unpaid balance</p>
              <p className="text-body-sm text-muted-foreground">{formatCents(balance.data)} needs to be paid.</p>
            </div>
            <Button asChild size="sm"><Link href={PAY_NOW_URL}>Pay</Link></Button>
          </div>
        ) : null}
        <p className="mt-3 text-body-sm text-muted-foreground">Check your bookings for other actions.</p>
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <section className={`${card} lg:col-span-2`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-title-lg text-foreground">Coming up</h2>
            <Link href="/activity/bookings" className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline">All bookings</Link>
          </div>
          <p className="text-body-sm text-muted-foreground">See upcoming rentals and lending in your booking dashboards.</p>
          <Link href="/owner?section=bookings" className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline">Lending bookings</Link>
        </section>
        <section className={card}>
          <h2 className="text-title-lg text-foreground">Shortcuts</h2>
          <nav aria-label="Shortcuts" className="mt-2">
            {shortcuts.map(({ href, label, icon: Icon }) => (
              <Link key={label} href={href} className="flex min-h-12 items-center gap-3 border-t border-border text-body-md text-foreground hover:text-primary">
                <Icon aria-hidden="true" className="size-5 text-muted-foreground" />
                <span className="flex-1">{label}</span>
                <ChevronRight aria-hidden="true" className="size-4" />
              </Link>
            ))}
          </nav>
        </section>
      </div>
    </PageContainer>
  );
}
