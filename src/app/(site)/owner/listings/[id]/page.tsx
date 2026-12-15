import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { formatDateSpan } from "@/components/booking/format";
import { PageContainer } from "@/components/layout/page-container";
import { ListingActions } from "@/components/owner/listing-actions";
import { Button } from "@/components/ui/button";
import { loadOwnerBidding, loadWizard, todayFor } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Your listing", robots: { index: false } };
export const dynamic = "force-dynamic";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-5";
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default async function OwnerListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl(`/owner/listings/${id}`));
  const [data, auction] = await Promise.all([loadWizard(db, user.id, id), loadOwnerBidding(db, id)]);
  if (!data || data.status === "archived") notFound();
  if (data.status === "draft") redirect(`/owner/listings/${id}/edit`);

  const today = todayFor(data.timezone);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const first = new Date(Date.UTC(year, month, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const monthTitle = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(first);

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <Link href="/owner/listings" className="inline-flex min-h-11 items-center gap-1 self-start text-label-lg text-primary hover:underline">
        <ChevronLeft aria-hidden="true" className="size-5" /> Your listings
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-headline-md">{data.title}</h1>
          <p className="text-body-md text-muted-foreground">
            {data.pricing ? `${formatCents(data.pricing.dailyRateCents)}/day · ` : ""}
            {data.status === "published" ? "Live" : data.status === "paused" ? "Paused" : data.status === "pending_review" ? "In review" : "Closed"}
          </p>
        </div>
        <Button asChild variant="secondary"><Link href={`/owner/listings/${id}/edit?step=pricing`}>Edit price</Link></Button>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <section className={card} aria-labelledby="listing-calendar">
            <h2 id="listing-calendar" className="text-title-lg">{monthTitle}</h2>
            <div className="grid grid-cols-7 gap-1 text-center">
              {weekdays.map((day) => <span key={day} className="text-body-sm text-muted-foreground">{day}</span>)}
              {Array.from({ length: lead }, (_, i) => <span key={`empty-${i}`} />)}
              {Array.from({ length: count }, (_, i) => {
                const date = `${today.slice(0, 7)}-${String(i + 1).padStart(2, "0")}`;
                const blocked = data.blocked.some((range) => date >= range.startsOn && date <= range.endsOn);
                return <span key={date} aria-label={`${date}${blocked ? ", blocked" : ""}`} className={blocked ? "grid min-h-11 place-items-center rounded-md bg-blocked-stripes line-through" : "grid min-h-11 place-items-center"}>{i + 1}</span>;
              })}
            </div>
            <p className="text-body-sm text-muted-foreground">Blocked dates are marked above.</p>
            <Link href={`/owner/listings/${id}/edit?step=availability`} className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">Edit availability and blocked dates</Link>
          </section>
          <section className={card}>
            <h2 className="text-title-lg">Bookings</h2>
            <Link href="/owner/listings?section=bookings" className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">View your bookings</Link>
          </section>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <section className={card}>
            <h2 className="text-title-lg">Settings</h2>
            <dl className="flex flex-col gap-3 text-body-md">
              {data.window ? <div><dt className="text-muted-foreground">Available</dt><dd>{formatDateSpan(data.window.opensOn, data.window.closesOn)}</dd></div> : null}
              {data.pickupHours.length ? <div><dt className="text-muted-foreground">Pickup hours</dt><dd>{data.pickupHours.map((h) => `${weekdays[(h.weekday + 6) % 7]} ${h.open}–${h.close}`).join(", ")}</dd></div> : null}
              {data.handoff ? <div><dt className="text-muted-foreground">Delivery</dt><dd>{data.handoff.deliveryEnabled ? data.handoff.deliveryFeeCents === null ? "Delivery offered" : formatCents(data.handoff.deliveryFeeCents) : "Pickup only"}</dd></div> : null}
              {data.pricing ? <div><dt className="text-muted-foreground">Discounts</dt><dd>{data.pricing.weeklyDiscountBps / 100}% weekly · {data.pricing.monthlyDiscountBps / 100}% monthly</dd></div> : null}
              <div><dt className="text-muted-foreground">Replacement value</dt><dd>{formatCents(data.itemValueCents)}</dd></div>
            </dl>
            <Link href={`/owner/listings/${id}/edit`} className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">Edit settings</Link>
          </section>
          <section className={card}>
            <h2 className="text-title-lg">Bidding</h2>
            {auction ? <p className="text-body-md">Open for bids: {formatDateSpan(auction.startDate, auction.endDate)}</p> : null}
            {data.status === "published" ? <Link href={`/owner/listings/${id}/bidding`} className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">{auction ? "See bidding" : "Open dates for bids"}</Link> : null}
          </section>
          <ListingActions data={data} />
        </div>
      </div>
    </PageContainer>
  );
}
