"use client";

import { Clock, Gavel, MapPin, Store, Timer } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatDateSpan } from "@/components/booking/format";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import { onboardingUrl, signInUrl } from "@/lib/auth/redirect";
import type { AuctionState } from "@/lib/auctions/schema";
import {
  bidViewKind,
  isExtended,
  paymentDeadline,
  spokenTimeLeft,
  type BidViewKind,
  type ViewerAuth,
} from "@/lib/auctions/view";
import { useAuctionState, useNow } from "@/lib/queries/use-auction";
import { formatDailyRate } from "@/lib/search/format";
import { BidForm } from "./bid-form";
import { BidHistory } from "./bid-history";
import { Countdown, formatClockTime, serverNow } from "./countdown";
import { PayDialog } from "./pay-dialog";

export type LiveBiddingListing = {
  id: string;
  title: string;
  area: string | null;
  photoPath: string | null;
  ownerName: string | null;
};

const PHASE_PILL: Record<AuctionState["phase"], { label: string; tone: "success" | "warning" | "neutral" | "info" }> = {
  scheduled: { label: "Starting soon", tone: "info" },
  live: { label: "Live bidding", tone: "success" },
  ended: { label: "Bidding ended", tone: "neutral" },
  offered: { label: "Bidding ended", tone: "neutral" },
  sold: { label: "Sold", tone: "neutral" },
  unsold: { label: "Ended unsold", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

/** Spoken when the viewer's state changes (polite). */
function statusMessage(kind: BidViewKind, s: AuctionState): string | null {
  const top = s.highestBidCents !== null ? formatDailyRate(s.highestBidCents) : null;
  switch (kind) {
    case "leading":
      return `You're the highest bidder at ${top}.`;
    case "outbid":
      return `You've been outbid. The highest bid is now ${top}.`;
    case "closing":
      return "Bidding has ended. Working out the winner.";
    case "won":
      return "You won this auction. Pay now to keep it.";
    case "offer_passed":
      return "The offer has passed to you. Pay now to rent it at your bid.";
    case "paid":
      return "Payment received. Your rental is booked.";
    case "lost":
      return "You didn't win this auction.";
    case "unsold":
      return "Bidding ended with no winner.";
    case "ended":
      return "Bidding has ended.";
    default:
      return null;
  }
}

export function LiveBiddingView({
  listing,
  initial,
  auth,
}: {
  listing: LiveBiddingListing;
  initial: AuctionState;
  auth: ViewerAuth;
}) {
  const { query, offsetMs } = useAuctionState(initial.id, initial);
  const state = query.data ?? initial;
  const kind = bidViewKind(state, auth);
  const extended = isExtended(state);
  const deadline = paymentDeadline(state);
  const nowMs = serverNow(useNow(30_000), offsetMs);
  const [payOpen, setPayOpen] = useState(false);
  const here = `/listings/${listing.id}/bid`;

  // One polite live region for status changes and key countdown moments (never every second).
  const [announcement, setAnnouncement] = useState("");
  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => (prev === text ? `${text}\u00a0` : text));
  }, []);
  const lastKind = useRef(kind);
  const lastEnd = useRef(state.endsAt);
  useEffect(() => {
    if (lastKind.current !== kind) {
      lastKind.current = kind;
      const msg = statusMessage(kind, state);
      if (msg) announce(msg);
    }
    if (lastEnd.current !== state.endsAt) {
      if (Date.parse(state.endsAt) > Date.parse(lastEnd.current)) {
        announce(`Bidding extended. It now ends at ${formatClockTime(state.endsAt)}.`);
      }
      lastEnd.current = state.endsAt;
    }
  }, [kind, state, announce]);

  const { refetch } = query;
  const refresh = useCallback(() => void refetch(), [refetch]);
  const endingMilestone = useCallback((spoken: string) => announce(`Bidding ends in ${spoken}.`), [announce]);
  const startMilestone = useCallback((spoken: string) => announce(`Bidding opens in ${spoken}.`), [announce]);
  const payMilestone = useCallback((spoken: string) => announce(`${spoken} left to pay.`), [announce]);

  const top = state.highestBidCents;
  const pill = PHASE_PILL[state.phase];
  const biddingOpen = kind === "live" || kind === "leading" || kind === "outbid";

  return (
    <div className="flex flex-col gap-6">
      <div aria-live="polite" aria-atomic="true" className="sr-only" data-testid="bid-announcer">
        {announcement}
      </div>

      <nav aria-label="Breadcrumb" className="text-body-md text-muted-foreground">
        <Link href={`/listings/${listing.id}`} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
          ← Back to {listing.title}
        </Link>
      </nav>

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-3">
          <article className="flex flex-col overflow-hidden rounded-lg border border-border bg-card sm:flex-row">
            <div className="relative aspect-4/3 w-full shrink-0 bg-surface-high sm:aspect-auto sm:w-2/5">
              <ImageWithFallback src={listing.photoPath} alt="" fill sizes="(min-width: 40rem) 280px, 100vw" className="object-cover" />
            </div>
            <div className="flex flex-1 flex-col gap-2 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusPill tone={pill.tone} icon={Gavel}>
                  {pill.label}
                </StatusPill>
                <p className="text-label-md text-muted-foreground" data-testid="bid-count">
                  {state.bidCount} {state.bidCount === 1 ? "bid" : "bids"}
                </p>
              </div>
              <h1 className="text-headline-md text-foreground">{listing.title}</h1>
              <p className="text-body-md text-muted-foreground">
                {formatDateSpan(state.startDate, state.endDate)} · {state.quantity}{" "}
                {state.quantity === 1 ? "unit" : "units"}
              </p>
              {listing.area ? (
                <p className="flex items-center gap-1 text-body-md text-muted-foreground">
                  <MapPin aria-hidden="true" className="size-4" /> {listing.area}
                </p>
              ) : null}
              <p className="flex items-center gap-1 text-body-md text-foreground" data-testid="pickup-only">
                <Store aria-hidden="true" className="size-4" /> Pickup only. Delivery isn&apos;t available for
                auction rentals yet.
              </p>
              {listing.ownerName ? (
                <p className="border-t border-border pt-2 text-label-md text-muted-foreground">
                  Owner: {listing.ownerName}
                </p>
              ) : null}
            </div>
          </article>

          <StatusBanner
            kind={kind}
            state={state}
            offsetMs={offsetMs}
            onPay={() => setPayOpen(true)}
            onPayMilestone={payMilestone}
            onDeadline={refresh}
          />

          <BidHistory bids={state.bids} nowMs={nowMs} />
        </div>

        <aside aria-label="Bidding" className="flex flex-col gap-5 rounded-lg border border-border bg-card p-5 lg:sticky lg:top-24 lg:col-span-2 lg:self-start">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
            <div>
              <p className="text-label-md text-muted-foreground">{top !== null ? "Current highest bid" : "Starting bid"}</p>
              <p className="text-display-sm text-primary" data-testid="highest-bid">
                {formatDailyRate(top ?? state.startingPriceCents)}
              </p>
              {biddingOpen && state.minNextBidCents !== null ? (
                <p className="text-label-md text-muted-foreground">
                  Next minimum {formatDailyRate(state.minNextBidCents)}
                </p>
              ) : null}
            </div>
            <div className="text-right">
              {state.phase === "live" ? (
                <>
                  <p className="text-label-md text-muted-foreground">Time left</p>
                  <Countdown
                    targetIso={state.endsAt}
                    offsetMs={offsetMs}
                    onMilestone={endingMilestone}
                    onElapsed={refresh}
                    className="block text-headline-md text-foreground tabular-nums"
                  />
                  <p className="text-label-sm text-muted-foreground">
                    <LocalTime iso={state.endsAt} variant="time" prefix="Ends " />
                  </p>
                </>
              ) : state.phase === "scheduled" ? (
                <>
                  <p className="text-label-md text-muted-foreground">Opens in</p>
                  <Countdown
                    targetIso={state.startsAt}
                    offsetMs={offsetMs}
                    onMilestone={startMilestone}
                    onElapsed={refresh}
                    className="block text-headline-md text-foreground tabular-nums"
                  />
                </>
              ) : (
                <p className="text-title-md text-foreground">Bidding closed</p>
              )}
            </div>
          </div>

          {extended && (state.phase === "live" || state.phase === "ended") ? (
            <div
              data-testid="extended-notice"
              className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-container p-3 text-body-md text-warning-foreground"
            >
              <Timer aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              <p>
                <span className="font-semibold">Bidding extended.</span> A late bid added time; it now ends at{" "}
                <LocalTime iso={state.endsAt} variant="time" />. It can run until <LocalTime iso={state.latestEndsAt} variant="time" /> at most.
              </p>
            </div>
          ) : null}

          {biddingOpen ? (
            <BidForm state={state} onPlaced={(cents) => announce(`Bid placed at ${formatDailyRate(cents)}.`)} />
          ) : kind === "signed_out" ? (
            <div className="flex flex-col gap-3">
              <p className="text-body-md text-foreground">Sign in to bid. You&apos;re only charged if you win.</p>
              <Button asChild size="lg" className="w-full">
                <Link href={signInUrl(here)}>Sign in to bid</Link>
              </Button>
            </div>
          ) : kind === "not_onboarded" ? (
            <div className="flex flex-col gap-3">
              <p className="text-body-md text-foreground">Finish setting up your account to bid.</p>
              <Button asChild size="lg" className="w-full">
                <Link href={onboardingUrl(here)}>Finish your profile</Link>
              </Button>
            </div>
          ) : kind === "owner" ? (
            <p className="text-body-md text-muted-foreground">You can&apos;t bid on your own auction.</p>
          ) : kind === "scheduled" ? (
            <p className="text-body-md text-muted-foreground">
              Bidding opens at <LocalTime iso={state.startsAt} variant="time" />. You&apos;re
              only charged if you win.
            </p>
          ) : (
            <p className="text-body-md text-muted-foreground">Bidding is closed.</p>
          )}

          <details className="rounded-md bg-surface-low">
            <summary className="flex min-h-11 cursor-pointer items-center px-4 text-label-lg text-foreground">
              How live bidding works
            </summary>
            <ul className="flex list-disc flex-col gap-1 px-4 pb-4 pl-8 text-body-md text-muted-foreground">
              <li>You bid a daily rate. Each bidder gets {state.rules.maxBidsPerBidder} bids.</li>
              <li>A bid must beat the highest by at least {formatDailyRate(state.rules.minIncrementCents)}.</li>
              <li>
                A bid in the last {spokenTimeLeft(state.rules.extensionWindowSeconds * 1000)} adds{" "}
                {spokenTimeLeft(state.rules.extensionSeconds * 1000)}.
              </li>
              <li>
                The winner has {spokenTimeLeft(state.rules.paymentMinutes * 60_000)} to pay, or the offer passes to
                the next bidder.
              </li>
            </ul>
          </details>
        </aside>
      </div>

      {deadline && state.viewer?.offer ? (
        <PayDialog
          auctionId={state.id}
          listingId={state.listingId}
          startDate={state.startDate}
          endDate={state.endDate}
          open={payOpen}
          onOpenChange={setPayOpen}
          paymentStarted={state.viewer.offer.paymentStartedAt !== null}
        />
      ) : null}
    </div>
  );
}

function StatusBanner({
  kind,
  state,
  offsetMs,
  onPay,
  onPayMilestone,
  onDeadline,
}: {
  kind: BidViewKind;
  state: AuctionState;
  offsetMs: number;
  onPay: () => void;
  onPayMilestone: (spoken: string) => void;
  onDeadline: () => void;
}) {
  const top = state.highestBidCents;
  const offer = state.viewer?.offer ?? null;
  const deadline = paymentDeadline(state);
  const payBy = deadline ? (
    deadline.kind === "finish" ? (
      <span>Finish payment by <LocalTime iso={deadline.at} variant="time" />.</span>
    ) : (
      <>
        <Countdown targetIso={deadline.at} offsetMs={offsetMs} onMilestone={onPayMilestone} onElapsed={onDeadline} />{" "}
        left to start payment (by <LocalTime iso={deadline.at} variant="time" />).
      </>
    )
  ) : null;
  const payAction = (
    <Button onClick={onPay} size="sm">
      <Clock aria-hidden="true" /> Pay now
    </Button>
  );

  switch (kind) {
    case "leading":
      return (
        <Banner
          tone="success"
          title={`You're leading at ${formatDailyRate(top ?? 0)}`}
          description="We'll show it here right away if someone bids higher."
        />
      );
    case "outbid":
      return (
        <Banner
          tone="warning"
          title="You've been outbid"
          description={`The highest bid is now ${formatDailyRate(top ?? 0)}. Bid again to take the lead.`}
        />
      );
    case "won":
      return (
        <Banner
          tone="success"
          title={`You won at ${formatDailyRate(offer?.dailyRateCents ?? 0)}`}
          description={payBy}
          action={payAction}
        />
      );
    case "offer_passed":
      return (
        <Banner
          tone="success"
          title="The offer passed to you"
          description={
            <>
              The winner didn&apos;t pay in time, so you can rent it at your bid of{" "}
              {formatDailyRate(offer?.dailyRateCents ?? 0)}. {payBy}
            </>
          }
          action={payAction}
        />
      );
    case "paid":
      return (
        <Banner
          tone="success"
          title="You won and paid"
          description="Your rental is booked."
          action={
            offer?.bookingId ? (
              <Button asChild size="sm" variant="secondary">
                <Link href={`/bookings/${offer.bookingId}/success`}>View booking</Link>
              </Button>
            ) : undefined
          }
        />
      );
    case "lost":
      return (
        <Banner
          tone="info"
          title="You didn't win"
          description={
            offer?.status === "lapsed"
              ? "Your time to pay ran out, so the offer moved on. Nothing was charged."
              : "Another bidder won this auction. Nothing was charged."
          }
        />
      );
    case "closing":
      return <Banner tone="info" title="Bidding has ended" description="Working out the winner. This takes a moment." />;
    case "unsold":
      return <Banner tone="info" title="Ended unsold" description="This auction ended without a winner." />;
    case "ended":
      return <Banner tone="info" title="Bidding has ended" />;
    case "owner":
      return (
        <Banner
          tone="info"
          title="This is your auction"
          description={
            state.winner
              ? `${state.winner.offerStatus === "paid" ? "Paid by" : "Waiting for payment from"} ${
                  state.winner.firstName ? `${state.winner.firstName} ${state.winner.lastInitial ?? ""}.` : state.winner.label
                }`
              : "You can watch bids here. Owners can't bid on their own auctions."
          }
        />
      );
    case "scheduled":
      return <Banner tone="info" title="Bidding hasn't started" description="Come back when it opens." />;
    case "signed_out":
      return <Banner tone="info" title="Watching live" description="Sign in to place a bid." />;
    case "not_onboarded":
      return <Banner tone="info" title="Almost ready to bid" description="Finish your profile to place a bid." />;
    case "live":
      return (
        <Banner
          tone="info"
          title={top !== null ? `Highest bid ${formatDailyRate(top)}` : "No bids yet"}
          description="Place a daily-rate bid. You're only charged if you win."
        />
      );
  }
}
