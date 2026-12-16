import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { formatDateSpan } from "@/components/booking/format";
import { PageContainer } from "@/components/layout/page-container";
import { ListingActions } from "@/components/owner/listing-actions";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { loadOwnerBidding, loadWizard, todayFor } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { BOOKING_STATUS } from "@/lib/dashboard/format";
import type { DashboardBookingStatus } from "@/lib/dashboard/schema";
import { loadListingCalendar } from "@/lib/payments/owner-data";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils/cn";

export const metadata: Metadata = { title: "Your listing", robots: { index: false } };
export const dynamic = "force-dynamic";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-5";
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const addMonths = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const monthsBetween = (a: string, b: string) =>
  (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));

export default async function OwnerListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl(`/owner/listings/${id}`));
  const [data, auction] = await Promise.all([loadWizard(db, user.id, id), loadOwnerBidding(db, id)]);
  if (!data || data.status === "archived") notFound();
  if (data.status === "draft") redirect(`/owner/listings/${id}/edit`);

  const today = todayFor(data.timezone);
  const thisMonth = today.slice(0, 7);
  // Up to 12 months either side of the current month.
  const ym = sp.month && MONTH.test(sp.month) && Math.abs(monthsBetween(thisMonth, sp.month)) <= 12 ? sp.month : thisMonth;
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7)) - 1;
  const first = new Date(Date.UTC(year, month, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const monthEnd = isoDay(new Date(Date.UTC(year, month, count)));
  const monthTitle = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(first);
  const yearOut = isoDay(new Date(Date.UTC(Number(today.slice(0, 4)) + 1, Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)))));
  const [calendar, upcoming] = await Promise.all([
    loadListingCalendar(db, id, `${ym}-01`, monthEnd),
    loadListingCalendar(db, id, today, yearOut),
  ]);
  const blockedRanges = calendar?.blocked ?? data.blocked;
  const prev = addMonths(ym, -1);
  const next = addMonths(ym, 1);
  const monthHref = (m: string) => `/owner/listings/${id}${m === thisMonth ? "" : `?month=${m}`}`;
  const dayState = (date: string) => {
    if (calendar?.bookings.some((b) => date >= b.startDate && date <= b.endDate)) return "booked" as const;
    if (calendar?.requests.some((r) => date >= r.startDate && date <= r.endDate)) return "requested" as const;
    if (blockedRanges.some((r) => date >= r.startsOn && date <= r.endsOn)) return "blocked" as const;
    return null;
  };
  const DAY: Record<"booked" | "requested" | "blocked", { label: string; className: string }> = {
    booked: { label: "booked", className: "border-info bg-info-container text-info-foreground" },
    requested: { label: "extension requested", className: "border-warning bg-warning-container text-warning-foreground" },
    blocked: { label: "blocked", className: "border-transparent bg-blocked-stripes line-through" },
  };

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
            <div className="flex items-center justify-between gap-3">
              <h2 id="listing-calendar" className="text-title-lg">{monthTitle}</h2>
              <nav aria-label="Calendar months" className="flex gap-1">
                {monthsBetween(thisMonth, prev) >= -12 ? (
                  <Link href={monthHref(prev)} aria-label="Previous month" className="grid size-11 place-items-center rounded-full text-foreground hover:bg-surface-high">
                    <ChevronLeft aria-hidden="true" className="size-5" />
                  </Link>
                ) : null}
                {monthsBetween(thisMonth, next) <= 12 ? (
                  <Link href={monthHref(next)} aria-label="Next month" className="grid size-11 place-items-center rounded-full text-foreground hover:bg-surface-high">
                    <ChevronRight aria-hidden="true" className="size-5" />
                  </Link>
                ) : null}
              </nav>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center">
              {weekdays.map((day) => <span key={day} className="text-body-sm text-muted-foreground">{day}</span>)}
              {Array.from({ length: lead }, (_, i) => <span key={`empty-${i}`} />)}
              {Array.from({ length: count }, (_, i) => {
                const date = `${ym}-${String(i + 1).padStart(2, "0")}`;
                const state = dayState(date);
                return (
                  <span
                    key={date}
                    aria-label={`${date}${state ? `, ${DAY[state].label}` : ""}`}
                    data-state={state ?? undefined}
                    className={cn("grid min-h-11 place-items-center rounded-md border", state ? DAY[state].className : "border-transparent", date < today && "opacity-50", date === today && "font-semibold underline")}
                  >
                    {i + 1}
                  </span>
                );
              })}
            </div>
            <ul aria-label="Calendar key" className="flex flex-wrap gap-4 text-body-sm text-muted-foreground">
              <li className="flex items-center gap-2"><span aria-hidden="true" className="size-4 rounded-sm border border-info bg-info-container" />Booked</li>
              {calendar ? <li className="flex items-center gap-2"><span aria-hidden="true" className="size-4 rounded-sm border border-warning bg-warning-container" />Extension requested</li> : null}
              <li className="flex items-center gap-2"><span aria-hidden="true" className="size-4 rounded-sm bg-blocked-stripes" />Blocked by you</li>
            </ul>
            <Link href={`/owner/listings/${id}/edit?step=availability`} className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">Edit availability and blocked dates</Link>
          </section>
          <section className={card} aria-labelledby="listing-bookings">
            <h2 id="listing-bookings" className="text-title-lg">Upcoming bookings</h2>
            {upcoming ? (
              upcoming.bookings.length === 0 ? (
                <p className="text-body-md text-muted-foreground">No upcoming bookings for this item.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {upcoming.bookings.map((b) => {
                    const st = BOOKING_STATUS[b.status as DashboardBookingStatus];
                    return (
                      <li key={b.bookingId}>
                        <Link href={`/bookings/${b.bookingId}`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-3 hover:underline">
                          <span className="text-body-md">
                            {formatDateSpan(b.startDate, b.endDate)}
                            {b.renterFirstName ? ` · ${b.renterFirstName}` : ""}
                            {b.quantity > 1 ? ` · ${b.quantity} units` : ""}
                          </span>
                          {st ? <StatusPill tone={st.tone} icon={st.icon}>{st.label}</StatusPill> : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : null}
            <Link href="/activity/bookings" className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">All your bookings</Link>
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
