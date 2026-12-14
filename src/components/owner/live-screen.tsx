"use client";

import { CreditCard, TrendingUp } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { Confetti } from "@/components/owner/confetti";
import { PayoutSetupButton } from "@/components/owner/payout-setup";
import { WizardFrame, previewFromData } from "@/components/owner/wizard-frame";
import { Card, CardTitle, Hint, StepHeading, linkButton, pillButton } from "@/components/owner/wizard-ui";
import type { OwnerBidding } from "@/lib/api/owner-listings";
import type { WizardConfig, WizardData } from "@/lib/api/schemas/owner-listing";
import { bidClosesOn, biddingUnavailableReason } from "@/lib/listing/bidding";
import { formatMoney } from "@/lib/search/format";
import { cn } from "@/lib/utils/cn";

const day = (iso: string, long = false) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    ...(long ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** `.card.next`: icon, title and text, and the action on the right (below on phones). */
function Next({
  icon: Icon,
  title,
  highlight = false,
  children,
  action,
}: {
  icon: typeof TrendingUp;
  title: string;
  /** Bidding is open: the card turns amber. */
  highlight?: boolean;
  children: React.ReactNode;
  action: React.ReactNode;
}) {
  return (
    <Card
      className={cn(
        "grid grid-cols-[auto_1fr] items-center gap-4 split:grid-cols-[auto_1fr_auto]",
        highlight && "border-warning bg-warning-container",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid size-11 place-items-center rounded-md",
          highlight ? "bg-card text-warning-foreground" : "bg-selected text-primary",
        )}
      >
        <Icon className="size-5.5" />
      </span>
      <div className="min-w-0">
        <CardTitle className="mb-0">{title}</CardTitle>
        <Hint>{children}</Hint>
      </div>
      <div className="col-span-full split:col-span-1 [&_a]:w-full [&_button]:w-full split:[&_a]:w-auto split:[&_button]:w-auto">{action}</div>
    </Card>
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
  const preview = { ...previewFromData(data, config, today), bidding: auction !== null };

  return (
    <WizardFrame
      preview={preview}
      previewNote={review ? "Goes live after review." : live ? "Live now." : "Not live."}
      config={config}
    >
      {celebrate && live ? <Confetti /> : null}
      <div className="animate-enter">
        <span
          className={cn(
            "mb-3 inline-flex items-center gap-2 rounded-full px-3 py-1 text-body-md font-semibold",
            review ? "bg-warning-container text-warning-foreground" : "bg-selected text-primary",
          )}
        >
          <i
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              review
                ? "bg-warning shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-warning)_18%,transparent)]"
                : "bg-primary shadow-[0_0_0_4px_color-mix(in_srgb,var(--color-primary)_18%,transparent)]",
            )}
          />
          {review ? "In review" : live ? "Live" : "Not live"}
        </span>
        <StepHeading title={heading} lede={lede} />

        <CardTitle className="mt-2 mb-3">What&apos;s next</CardTitle>
        <Next
          icon={TrendingUp}
          highlight={auction !== null}
          title={auction ? `Open for bids: ${day(auction.startDate)} – ${day(auction.endDate)}` : "Busy dates coming up?"}
          action={
            auction ? (
              <Link href={`/owner/listings/${data.id}/bidding`} className={pillButton()}>
                See details
              </Link>
            ) : bidBlock || !live ? (
              <button type="button" disabled className={pillButton(true)}>
                Open dates for bids
              </button>
            ) : (
              <Link href={`/owner/listings/${data.id}/bidding`} className={pillButton(true)}>
                Open dates for bids
              </Link>
            )
          }
        >
          {auction
            ? `Bids start at ${formatMoney(auction.startingPriceCents)}/day. Bidding closes ${day(bidClosesOn(auction.startDate), true)}.`
            : review
              ? "Once your listing is live, you can let renters bid on dates like holidays."
              : (bidBlock ??
                "Let renters bid on dates like holidays or long weekends. The highest daily offer wins, and never below the lowest price you set.")}
        </Next>
        {!payoutsReady ? (
          <Next
            icon={CreditCard}
            title="Set up payouts"
            action={<PayoutSetupButton compact label="Set up payouts" variant="secondary" className={pillButton()} />}
          >
            Add your bank details so your earnings reach you. Takes about 5 minutes. You can also do it after your first
            booking.
          </Next>
        ) : null}

        <div className="flex flex-wrap gap-1">
          {live ? (
            <Link href={`/listings/${data.id}`} className={linkButton}>
              View your listing
            </Link>
          ) : null}
          <Link href="/owner/listings/new" className={linkButton}>
            List another item
          </Link>
          <Link href="/owner" className={linkButton}>
            Go to your dashboard
          </Link>
        </div>
      </div>
    </WizardFrame>
  );
}
