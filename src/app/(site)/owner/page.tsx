import { CalendarX2, Gavel, LayoutList } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DashHeader, Pager } from "@/components/dashboard/dash-ui";
import { SectionNav } from "@/components/dashboard/section-nav";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import {
  OwnerAuctionRow,
  OwnerBookingRow,
  OwnerListingRow,
  SummaryCards,
} from "@/components/dashboard/owner-sections";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PayoutSetupButton } from "@/components/owner/payout-setup";
import { Banner } from "@/components/ui/banner";
import { signInUrl } from "@/lib/auth/redirect";
import { EarningsSummarySchema } from "@/lib/payments/earnings";
import { formatCents } from "@/lib/search/format";
import { OWNER_SECTIONS, type OwnerSection } from "@/lib/dashboard/schema";
import {
  getOwnerAuctions,
  getOwnerBookings,
  getOwnerListings,
  getOwnerSummary,
} from "@/lib/dashboard/service";
import { loadListingMetrics } from "@/lib/payments/owner-data";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Your activity · Owning", robots: { index: false } };
export const dynamic = "force-dynamic";

const LABEL: Record<OwnerSection, string> = {
  listings: "My listings",
  bookings: "Bookings",
  auctions: "My auctions",
};

const parseSection = (v?: string): OwnerSection =>
  (OWNER_SECTIONS as readonly string[]).includes(v ?? "") ? (v as OwnerSection) : "listings";
const parsePage = (v?: string) => Math.max(1, Math.min(Number.parseInt(v ?? "1", 10) || 1, 10_000));

/** Screen 09. Everything comes from owner-scoped server functions; nothing is filtered in the browser. */
export default async function OwnerDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const section = parseSection(sp.section);
  const page = parsePage(sp.page);
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/owner"));

  const [summary, listings, bookings, auctions, earnings, metrics] = await Promise.all([
    getOwnerSummary(db),
    section === "listings" ? getOwnerListings(db, page) : null,
    section === "bookings" ? getOwnerBookings(db, page) : null,
    section === "auctions" ? getOwnerAuctions(db, page) : null,
    db.rpc("owner_earnings_summary"),
    section === "listings" ? loadListingMetrics(db) : null,
  ]);
  const held = EarningsSummarySchema.safeParse(earnings.data);
  // Earnings wait until payout setup is done; say so only when there is something waiting.
  const heldCents = held.success && !held.data.payoutsEnabled ? held.data.accruingCents : 0;
  const href = (s: OwnerSection, p = 1) => `/owner/listings?section=${s}${p > 1 ? `&page=${p}` : ""}`;
  const total = listings?.total ?? bookings?.total ?? auctions?.total ?? 0;
  const by = summary.listingsByStatus;

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <DashHeader title="Your activity" intro="Listings, bookings on your items and auctions." showMode={false} />
      <ActivityNav current="listings" />
      {heldCents > 0 ? (
        <Banner
          tone="warning"
          title={`${formatCents(heldCents)} is waiting for you`}
          description="Add your bank details and we'll send it. It takes about 5 minutes."
          action={<PayoutSetupButton label="Set up payouts" />}
        />
      ) : null}
      <SummaryCards s={summary} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionNav
          label="Owner sections"
          current={section}
          items={OWNER_SECTIONS.map((s) => ({ id: s, label: LABEL[s], href: href(s) }))}
        />
        <Button asChild size="sm">
          <Link href="/owner/listings/new">New listing</Link>
        </Button>
      </div>
      <section aria-label={LABEL[section]} className="flex flex-col gap-4">
        {listings ? (
          listings.items.length === 0 ? (
            <EmptyState
              icon={LayoutList}
              title="No listings yet"
              description="Create a draft any time. You can publish before setting up payouts."
            />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {listings.items.map((l) => (
                <li key={l.id}>
                  <OwnerListingRow l={l} m={metrics?.get(l.id)} />
                </li>
              ))}
              <li>
                <Link href="/owner/listings/new" className="flex min-h-72 h-full flex-col items-center justify-center rounded-lg border border-dashed border-border p-6 text-label-lg text-primary hover:border-primary">
                  <span aria-hidden="true" className="text-headline-lg">+</span>
                  List something new
                </Link>
              </li>
            </ul>
          )
        ) : null}
        {bookings ? (
          bookings.items.length === 0 ? (
            <EmptyState
              icon={CalendarX2}
              title="No bookings yet"
              description={
                by.published > 0
                  ? "Bookings on your listings will appear here."
                  : "Publish a listing and bookings will appear here."
              }
            />
          ) : (
            <ul className="flex flex-col gap-4">
              {bookings.items.map((b) => (
                <li key={b.id}>
                  <OwnerBookingRow b={b} />
                </li>
              ))}
            </ul>
          )
        ) : null}
        {auctions ? (
          auctions.items.length === 0 ? (
            <EmptyState
              icon={Gavel}
              title="No auctions yet"
              description="Open dates for bids from a live listing to run an auction."
            />
          ) : (
            <ul className="flex flex-col gap-4">
              {auctions.items.map((a) => (
                <li key={a.auctionId}>
                  <OwnerAuctionRow a={a} />
                </li>
              ))}
            </ul>
          )
        ) : null}
        <Pager page={page} total={total} hrefFor={(p) => href(section, p)} />
      </section>
    </PageContainer>
  );
}
