"use client";

import { ChevronRight, Gavel, LifeBuoy, Plus, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatDateSpan } from "@/components/booking/format";
import { Thumb } from "@/components/dashboard/dash-ui";
import { Button } from "@/components/ui/button";
import { ActivityOverviewSchema, type ActivityOverview as Overview } from "@/lib/dashboard/activity-overview";
import { BOOKING_STATUS } from "@/lib/dashboard/format";
import { PAY_NOW_URL } from "@/lib/payments/pay-now";
import { formatCents } from "@/lib/search/format";

const card = "rounded-xl border border-border bg-card p-5 shadow-card";
const shortcuts = [
  { href: "/owner/listings/new", label: "List something", icon: Plus },
  { href: "/activity/bookings", label: "Claims and disputes", icon: ShieldAlert },
  { href: "/help", label: "Support", icon: LifeBuoy },
  { href: "/bids", label: "Live bids", icon: Gavel },
];
const labels = {
  pickup: "Open", extension: "Review", return: "Check return", balance: "Pay", auction: "Pay", claim: "Open",
} as const;

function actionHref(action: Overview["actions"][number]) {
  if (action.kind === "balance") return PAY_NOW_URL;
  if (action.kind === "auction") return `/listings/${action.listingId}/bid`;
  return `/bookings/${action.bookingId}`;
}

export function ActivityOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetch("/api/activity/overview", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Activity request failed (${response.status})`);
        return ActivityOverviewSchema.parse(await response.json());
      })
      .then(setData)
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        console.error("[activity] could not load overview", reason);
        setError(true);
      });
    return () => controller.abort();
  }, [attempt]);

  if (error) {
    return (
      <div role="alert" className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <p>We couldn&apos;t load your activity. Please try again.</p>
        <Button type="button" onClick={retry}>Retry</Button>
      </div>
    );
  }
  if (!data) return <p role="status" className="text-body-md text-muted-foreground">Loading activity…</p>;

  const month = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" })
    .format(new Date(`${data.monthStart}T00:00:00Z`));
  const stats = [
    { label: "Renting now", value: String(data.rentingNow), href: "/activity/bookings?tab=active" },
    { label: "Lending now", value: String(data.lendingNow), href: "/owner?section=bookings" },
    { label: `Paid out in ${month}`, value: formatCents(data.paidOutThisMonthCents), href: "/owner/earnings" },
    { label: "Unread messages", value: String(data.unreadMessages), href: "/messages" },
  ];

  return (
    <>
      <section aria-label="Activity summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <Link key={stat.label} href={stat.href} className={card}>
            <span className="block text-body-sm text-muted-foreground">{stat.label}</span>
            <span className="block text-headline-md text-foreground tabular-nums">{stat.value}</span>
          </Link>
        ))}
      </section>
      <section className={card}>
        <h2 className="text-title-lg text-foreground">Needs you ({data.actions.length})</h2>
        {data.actions.length === 0 ? <p className="mt-3 text-body-sm text-muted-foreground">You&apos;re all caught up.</p> : (
          <ul>
            {data.actions.map((action, index) => (
              <li key={`${action.kind}-${action.bookingId ?? action.auctionId}-${index}`} className="flex flex-wrap items-center gap-3 border-t border-border py-4">
                <span className="rounded-full bg-selected px-3 py-1 text-label-md text-selected-foreground">
                  {action.kind === "balance" || action.kind === "return" ? "Now" : new Intl.DateTimeFormat("en-US", action.kind === "pickup"
                    ? { hour: "numeric", minute: "2-digit", timeZone: data.timeZone }
                    : { month: "short", day: "numeric", timeZone: data.timeZone }).format(new Date(action.dueAt))}
                </span>
                <div className="min-w-0 flex-1 basis-32">
                  <p className="text-title-md text-foreground">{action.title}</p>
                  <p className="text-body-sm text-muted-foreground">{action.detail}</p>
                </div>
                <Button asChild size="sm"><Link href={actionHref(action)}>{labels[action.kind]}</Link></Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <section className={`${card} lg:col-span-2`}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-title-lg text-foreground">Coming up</h2>
            <Link href="/activity/bookings" className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline">All bookings</Link>
          </div>
          {data.comingUp.length === 0 ? <p className="text-body-sm text-muted-foreground">You&apos;re all caught up.</p> : (
            <ul>
              {data.comingUp.map((booking) => (
                <li key={booking.bookingId}>
                  <Link href={`/bookings/${booking.bookingId}`} className="flex flex-wrap items-center gap-3 border-t border-border py-4 text-foreground">
                    <Thumb path={booking.photoPath} className="size-14 sm:size-14" />
                    <div className="min-w-0 flex-1 basis-32">
                      <p className="text-title-md">{booking.title}</p>
                      <p className="text-body-sm text-muted-foreground">{formatDateSpan(booking.startDate, booking.endDate)}</p>
                    </div>
                    <span className="rounded-full bg-selected px-3 py-1 text-label-md text-selected-foreground">{booking.role === "renter" ? "Renting" : "Lending"}</span>
                    <span className="rounded-full bg-surface-high px-3 py-1 text-label-md">{BOOKING_STATUS[booking.status].label}</span>
                    <span className="text-title-md tabular-nums">{formatCents(booking.amountCents)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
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
    </>
  );
}
