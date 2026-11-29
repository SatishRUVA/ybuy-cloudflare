"use client";

import { CircleCheck, Clock, Gavel, Landmark, ListPlus } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { Confetti } from "@/components/owner/confetti";
import { PayoutSetupButton } from "@/components/owner/payout-setup";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import type { OwnerBidding } from "@/lib/api/owner-listings";
import type { WizardConfig, WizardData } from "@/lib/api/schemas/owner-listing";
import { biddingUnavailableReason } from "@/lib/listing/bidding";
import { formatMoney } from "@/lib/search/format";

const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function Next({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: typeof Gavel;
  title: string;
  children: React.ReactNode;
  action: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center">
      <span
        aria-hidden="true"
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-selected text-primary"
      >
        <Icon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="text-title-md text-foreground">{title}</h3>
        <div className="text-body-md text-muted-foreground">{children}</div>
      </div>
      <div className="sm:shrink-0">{action}</div>
    </section>
  );
}

/**
 * Shown after publishing and whenever the owner comes back to a live listing: the badge (Live or In
 * review), confetti once, and what to do next. Bidding and payouts are offered here, never in the wizard.
 */
export function LiveScreen({
  data,
  config,
  today,
  auction,
  celebrate,
}: {
  data: WizardData;
  config: WizardConfig;
  today: string;
  auction: OwnerBidding | null;
  /** True only right after publishing, so reloading the page doesn't replay the confetti. */
  celebrate: boolean;
}) {
  // Drop ?new=1 so reloading the page doesn't replay the confetti.
  useEffect(() => {
    if (celebrate) window.history.replaceState(null, "", window.location.pathname);
  }, [celebrate]);
  const review = data.status === "pending_review";
  const live = data.status === "published";
  const w = data.window;
  const payoutsReady = config.payouts.detailsSubmitted && config.payouts.payoutsEnabled;
  const bidBlock =
    w && live
      ? biddingUnavailableReason(
          today,
          {
            opensOn: w.opensOn,
            closesOn: w.closesOn,
            noticeDays: w.noticeDays,
            weekdays: w.weekdays,
            blocked: data.blocked,
          },
          {
            minStartDays: config.bidding.minStartDays,
            floorBps: config.bidding.floorBps,
            capBps: config.bidding.capBps,
            maxDays: config.pricing.maxRentalDays,
          },
        )
      : null;

  const heading = review
    ? "Thanks! We're taking a quick look"
    : live
      ? "Your listing is live"
      : data.status === "closed"
        ? "Your listing has closed"
        : "Listing saved";
  const lede = review
    ? "We check some listings before they go live. You'll get an email within 1 business day."
    : live && w
      ? `Renters can now find "${data.title}" and book it for ${day(w.opensOn)} – ${day(w.closesOn)}. We'll remind you before it closes so you can reopen it with one tap.`
      : "Open it again from your dashboard when you're ready.";

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      {celebrate && live ? <Confetti /> : null}
      <header className="flex flex-col items-start gap-3">
        <StatusPill tone={review ? "warning" : "success"} icon={review ? Clock : CircleCheck}>
          {review ? "In review" : live ? "Live" : "Not live"}
        </StatusPill>
        <h1 id="step-title" tabIndex={-1} className="text-headline-md text-foreground">
          {heading}
        </h1>
        <p className="text-body-lg text-muted-foreground">{lede}</p>
      </header>

      <h2 className="text-title-lg text-foreground">What&apos;s next</h2>
      <div className="flex flex-col gap-3">
        <Next
          icon={Gavel}
          title={auction ? `Open for bids: ${day(auction.startDate)} – ${day(auction.endDate)}` : "Busy dates coming up?"}
          action={
            auction ? (
              <Button asChild variant="secondary">
                <Link href={`/owner/listings/${data.id}/bidding`}>See details</Link>
              </Button>
            ) : bidBlock || !live ? (
              <Button disabled>Open dates for bids</Button>
            ) : (
              <Button asChild>
                <Link href={`/owner/listings/${data.id}/bidding`}>Open dates for bids</Link>
              </Button>
            )
          }
        >
          {auction
            ? `Bids start at ${formatMoney(auction.startingPriceCents)}/day.`
            : review
              ? "Once your listing is live, you can let renters bid on dates like holidays."
              : (bidBlock ??
                "Let renters bid on dates like holidays or long weekends. The highest daily offer wins, and never below the lowest price you set.")}
        </Next>
        {!payoutsReady ? (
          <Next icon={Landmark} title="Set up payouts" action={null}>
            <span className="block pb-3">
              Add your bank details so your earnings reach you. Takes about 5 minutes. You can also do it after your
              first booking.
            </span>
            <PayoutSetupButton label="Set up payouts" variant="secondary" />
          </Next>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {live ? (
          <Button asChild variant="link">
            <Link href={`/listings/${data.id}`}>View your listing</Link>
          </Button>
        ) : null}
        <Button asChild variant="link">
          <Link href="/owner/listings/new">
            <ListPlus aria-hidden="true" /> List another item
          </Link>
        </Button>
        <Button asChild variant="link">
          <Link href="/owner">Go to your dashboard</Link>
        </Button>
      </div>
    </div>
  );
}
