import { CalendarX2, Gavel, Heart } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Banner } from "@/components/ui/banner";
import { BidCard, BookingCard, SavedCard } from "@/components/dashboard/renter-cards";
import { DashHeader, Pager } from "@/components/dashboard/dash-ui";
import { SectionNav } from "@/components/dashboard/section-nav";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { signInUrl } from "@/lib/auth/redirect";
import { getRenterCounts, getRenterTab } from "@/lib/dashboard/service";
import { RENTER_TABS, type RenterBooking, type RenterTab } from "@/lib/dashboard/schema";
import { PAY_NOW_URL } from "@/lib/payments/pay-now";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import Link from "next/link";

export const metadata: Metadata = { title: "Your activity · Renting", robots: { index: false } };
export const dynamic = "force-dynamic";

const LABEL: Record<RenterTab, string> = {
  upcoming: "Upcoming",
  active: "Active",
  past: "Past",
  saved: "Saved",
  bids: "Bids",
};

const EMPTY: Record<RenterTab, { title: string; description: string }> = {
  upcoming: { title: "No upcoming rentals", description: "When you book something, it shows up here." },
  active: { title: "Nothing rented right now", description: "Items you currently have out appear here." },
  past: { title: "No past rentals yet", description: "Finished, cancelled and expired bookings appear here." },
  saved: { title: "No saved listings", description: "Tap the heart on a listing to keep it here." },
  bids: { title: "No bids yet", description: "Auctions you bid on appear here with your standing." },
};

const parseTab = (v?: string): RenterTab =>
  (RENTER_TABS as readonly string[]).includes(v ?? "") ? (v as RenterTab) : "upcoming";
const parsePage = (v?: string) => Math.max(1, Math.min(Number.parseInt(v ?? "1", 10) || 1, 10_000));

/** Screen 08. Each tab is read by the server through a function that only returns the caller's rows. */
export default async function RenterActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const tab = parseTab(sp.tab);
  const page = parsePage(sp.page);
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/activity/bookings"));

  const [counts, data, due] = await Promise.all([
    getRenterCounts(db),
    getRenterTab(db, tab, page),
    // A failed lookup only hides the banner; the booking routes still enforce the block.
    db.rpc("my_unpaid_balance_cents", {}).then(({ data: cents }) => (typeof cents === "number" ? cents : 0)),
  ]);
  // The banner points at the booking itself (or the tab holding it): one that starts today is in Active.
  let windowsHref = "/activity/bookings?tab=upcoming";
  let windowsLabel = "See upcoming";
  if (counts.needsWindows > 0) {
    try {
      const [upcoming, active] = await Promise.all([getRenterTab(db, "upcoming", 1), getRenterTab(db, "active", 1)]);
      const pending = [...active.items, ...upcoming.items].filter(
        (i): i is RenterBooking => "needsWindows" in i && i.needsWindows,
      );
      if (counts.needsWindows === 1 && pending[0]) {
        windowsHref = `/bookings/${pending[0].id}`;
        windowsLabel = "Choose windows";
      } else if (!upcoming.items.some((i) => "needsWindows" in i && i.needsWindows) && pending.length) {
        windowsHref = "/activity/bookings?tab=active";
        windowsLabel = "See active";
      }
    } catch {
      /* keep the default link */
    }
  }
  const href = (t: RenterTab, p = 1) => `/activity/bookings?tab=${t}${p > 1 ? `&page=${p}` : ""}`;
  const empty = EMPTY[tab];

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <DashHeader title="Your activity" intro="Bookings, saved listings and bids." showMode={false} />
      <ActivityNav current="bookings" />
      {due > 0 ? (
        <Banner
          tone="warning"
          title={`You have an unpaid balance of ${formatCents(due)}`}
          description="A charge on a past rental couldn't be collected. Pay it to book, bid or pay for an auction."
          action={
            <Button asChild size="sm">
              <Link href={PAY_NOW_URL}>Pay now</Link>
            </Button>
          }
        />
      ) : null}
      {counts.needsWindows > 0 ? (
        <Banner
          tone="warning"
          title={`${counts.needsWindows} ${counts.needsWindows === 1 ? "booking needs" : "bookings need"} pickup windows`}
          description="Open the booking to choose when you'll meet the owner. If you don't, we'll assign the first open windows."
          action={
            <Button asChild variant="secondary" size="sm">
              <Link href={windowsHref}>{windowsLabel}</Link>
            </Button>
          }
        />
      ) : null}
      <SectionNav
        label="Rental sections"
        current={tab}
        items={RENTER_TABS.map((t) => ({ id: t, label: LABEL[t], count: counts[t], href: href(t) }))}
      />
      <section aria-label={LABEL[tab]} className="flex flex-col gap-4">
        {data.items.length === 0 ? (
          <EmptyState
            icon={tab === "bids" ? Gavel : tab === "saved" ? Heart : CalendarX2}
            title={empty.title}
            description={empty.description}
            action={
              <Button asChild variant="secondary">
                <Link href="/search">Browse rentals</Link>
              </Button>
            }
          />
        ) : (
          <ul className="flex flex-col gap-4">
            {data.items.map((item) => (
              <li key={"id" in item ? item.id : "auctionId" in item ? item.auctionId : item.listingId}>
                {"auctionId" in item ? (
                  <BidCard bid={item} />
                ) : "savedAt" in item ? (
                  <SavedCard item={item} />
                ) : (
                  <BookingCard b={item} />
                )}
              </li>
            ))}
          </ul>
        )}
        <Pager page={page} total={data.total} hrefFor={(p) => href(tab, p)} />
      </section>
    </PageContainer>
  );
}
