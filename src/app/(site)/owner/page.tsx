import { CalendarX2, Gavel, LayoutList } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DashHeader, Pager, SectionNav } from "@/components/dashboard/dash-ui";
import {
  OwnerAuctionRow,
  OwnerBookingRow,
  OwnerListingRow,
  SummaryCards,
} from "@/components/dashboard/owner-sections";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { signInUrl } from "@/lib/auth/redirect";
import { OWNER_SECTIONS, type OwnerSection } from "@/lib/dashboard/schema";
import {
  getOwnerAuctions,
  getOwnerBookings,
  getOwnerListings,
  getOwnerSummary,
} from "@/lib/dashboard/service";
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

  const [summary, listings, bookings, auctions] = await Promise.all([
    getOwnerSummary(db),
    section === "listings" ? getOwnerListings(db, page) : null,
    section === "bookings" ? getOwnerBookings(db, page) : null,
    section === "auctions" ? getOwnerAuctions(db, page) : null,
  ]);
  const href = (s: OwnerSection, p = 1) => `/owner?section=${s}${p > 1 ? `&page=${p}` : ""}`;
  const total = listings?.total ?? bookings?.total ?? auctions?.total ?? 0;
  const by = summary.listingsByStatus;

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <DashHeader title="Your activity" intro="Listings, bookings on your items and auctions." />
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
              description="Create a draft any time. Publishing needs finished payout setup."
            />
          ) : (
            <ul className="flex flex-col gap-4">
              {listings.items.map((l) => (
                <li key={l.id}>
                  <OwnerListingRow l={l} />
                </li>
              ))}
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
              description="Turn on bidding in a listing's pricing step to run an auction."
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
