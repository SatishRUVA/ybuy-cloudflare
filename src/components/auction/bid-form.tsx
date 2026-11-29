"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { fieldClasses } from "@/components/ui/input";
import { formatDateSpan } from "@/components/booking/format";
import { AuctionRejected } from "@/lib/api/auctions";
import type { AuctionState } from "@/lib/auctions/schema";
import { centsToInput, parseDollarsToCents } from "@/lib/auctions/view";
import { usePlaceBid } from "@/lib/queries/use-auction";
import { formatDailyRate } from "@/lib/search/format";
import { cn } from "@/lib/utils/cn";
import { PayNowLink } from "@/components/payments/pay-now-link";
import { formatClockTime } from "./countdown";

/**
 * Daily-rate bid with a confirmation step. The minimum, the bids left and every rule come from
 * the server; a refused bid shows the server's message (and its new minimum for too_low).
 */
export function BidForm({
  state,
  onPlaced,
}: {
  state: AuctionState;
  onPlaced: (amountCents: number) => void;
}) {
  const min = state.minNextBidCents;
  const viewer = state.viewer;
  const [value, setValue] = useState(min !== null ? centsToInput(min) : "");
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [balanceDue, setBalanceDue] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // "Book now" is a bid at the Book now price: it ends bidding and the bidder pays straight away.
  const [bookNow, setBookNow] = useState(false);
  const bookNowCents = state.maxBidCents;
  const canBookNow = bookNowCents !== null && (state.highestBidCents ?? 0) < bookNowCents;
  const bid = usePlaceBid(state.id);

  // Follow the live minimum until the bidder types their own amount.
  useEffect(() => {
    if (!dirty && min !== null) setValue(centsToInput(min));
  }, [min, dirty]);

  const amount = bookNow && bookNowCents !== null ? bookNowCents : parseDollarsToCents(value);
  const remaining = viewer?.bidsRemaining ?? 0;
  const max = state.rules.maxBidsPerBidder;

  if (remaining === 0) {
    return (
      <p className="rounded-md bg-surface-low p-4 text-body-md text-foreground">
        You&apos;ve used all {max} of your bids. We&apos;ll tell you here if you win.
      </p>
    );
  }

  const review = () => {
    if (amount === null) {
      setError("Enter a daily rate in dollars, like 12.50.");
      return;
    }
    setError(undefined);
    setBookNow(false);
    setConfirming(true);
  };

  const startBookNow = () => {
    setError(undefined);
    setBookNow(true);
    setConfirming(true);
  };

  const submit = () => {
    if (amount === null) return;
    bid.mutate(amount, {
      onSuccess: () => {
        setConfirming(false);
        setDirty(false);
        onPlaced(amount);
      },
      onError: (err) => {
        setConfirming(false);
        setBalanceDue(err instanceof AuctionRejected && err.code === "unpaid_balance");
        if (err instanceof AuctionRejected) {
          const floor = err.minBidCents;
          setError(floor !== undefined ? `${err.message} The minimum is ${formatDailyRate(floor)}.` : err.message);
          if (floor !== undefined) {
            setValue(centsToInput(floor));
            setDirty(false);
          }
        } else {
          setError("We couldn't place your bid. Check your connection and try again.");
        }
      },
    });
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        review();
      }}
      noValidate
    >
      <FormField
        label="Your daily bid"
        hint={
          <>
            {min !== null ? <>Minimum next bid {formatDailyRate(min)}</> : null}
            {state.maxBidCents !== null ? <> · Book now price {formatDailyRate(state.maxBidCents)}</> : null}
          </>
        }
        error={error}
      >
        {(control) => (
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-body-lg text-muted-foreground"
              >
                $
              </span>
              <input
                {...control}
                name="amount"
                inputMode="decimal"
                autoComplete="off"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setDirty(true);
                  setError(undefined);
                }}
                className={cn(fieldClasses, "pr-14 pl-7")}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-body-md text-muted-foreground"
              >
                /day
              </span>
            </div>
          </div>
        )}
      </FormField>
      {balanceDue ? <PayNowLink /> : null}
      <p className="text-label-md text-muted-foreground" data-testid="bids-left">
        Bids left: {remaining} of {max}
      </p>
      <p className="rounded-md bg-surface-low p-3 text-body-md text-foreground">
        You&apos;re only charged if you win. No payment is taken when you bid.
      </p>
      <Button type="submit" size="lg" className="w-full">
        Place bid
      </Button>
      {canBookNow ? (
        <Button type="button" size="lg" variant="secondary" className="w-full" onClick={startBookNow}>
          Book now, {formatDailyRate(bookNowCents)}
        </Button>
      ) : null}
      {state.capCents != null ? (
        <p className="text-body-md text-muted-foreground">
          Pickup only on these dates, so delivery isn&apos;t offered. Bidding closes{" "}
          <span suppressHydrationWarning>{formatClockTime(state.endsAt)}</span>.
        </p>
      ) : null}

      <Dialog open={confirming} onOpenChange={(open) => !bid.isPending && setConfirming(open)}>
        <DialogContent
          title={bookNow ? "Book now" : "Confirm your bid"}
          description={`${amount !== null ? formatDailyRate(amount) : ""} for ${formatDateSpan(state.startDate, state.endDate)} · ${state.quantity} unit${state.quantity === 1 ? "" : "s"}`}
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary" disabled={bid.isPending}>
                  Cancel
                </Button>
              </DialogClose>
              <Button onClick={submit} loading={bid.isPending}>
                Confirm bid
              </Button>
            </>
          }
        >
          {bookNow ? (
            <ul className="flex list-disc flex-col gap-2 pl-5 text-body-md text-foreground">
              <li>Bidding ends right away and the dates are yours.</li>
              <li>You&apos;ll pay next, at the Book now price. It uses 1 of your {remaining} remaining bids.</li>
            </ul>
          ) : (
          <ul className="flex list-disc flex-col gap-2 pl-5 text-body-md text-foreground">
            <li>You&apos;re only charged if you win.</li>
            <li>A bid can&apos;t be withdrawn. This uses 1 of your {remaining} remaining bids.</li>
            <li>If you win, you have a limited time to pay before the offer moves on.</li>
          </ul>
          )}
        </DialogContent>
      </Dialog>
    </form>
  );
}
