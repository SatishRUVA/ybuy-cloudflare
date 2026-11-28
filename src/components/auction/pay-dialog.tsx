"use client";

import { Store } from "lucide-react";
import { useState } from "react";
import { PickupWindowPicker, windowMissing } from "@/components/booking/pickup-window-picker";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { SwitchField } from "@/components/ui/switch";
import { AuctionRejected } from "@/lib/api/auctions";
import { useAuctionQuote, usePayAuction } from "@/lib/queries/use-auction";
import { usePickupSlots } from "@/lib/queries/use-handoff";
import { LiabilityNote } from "@/components/booking/liability-note";
import { formatCents } from "@/lib/search/format";
import { PayNowLink } from "@/components/payments/pay-now-link";

/**
 * "Pay now" for the winner (or the bidder the offer passed to). Extras are chosen here, before a
 * Checkout Session exists, and priced by the server at the winning rate; then the existing
 * auction pay flow opens Stripe Checkout. Once payment has started, extras are locked.
 */
export function PayDialog({
  auctionId,
  listingId,
  startDate,
  endDate,
  open,
  onOpenChange,
  paymentStarted,
}: {
  auctionId: string;
  listingId: string;
  startDate: string;
  endDate: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  paymentStarted: boolean;
}) {
  const [protection, setProtection] = useState(false);
  const [installation, setInstallation] = useState(false);
  const [pickupWin, setPickupWin] = useState<string | null>(null);
  const [returnWin, setReturnWin] = useState<string | null>(null);
  const req = paymentStarted ? {} : { protection, installation };
  const quote = useAuctionQuote(auctionId, req, open);
  const pay = usePayAuction(auctionId);
  const q = quote.data?.quote ?? null;
  const locked = paymentStarted || quote.data?.extrasLocked === true;
  // Windows are chosen here too. Once payment started the booking already has them (or the
  // renter is asked for them afterwards), so the pickers go away.
  const pickupQ = usePickupSlots(listingId, startDate, open && !paymentStarted);
  const returnQ = usePickupSlots(listingId, endDate, open && !paymentStarted);
  const windowsNeeded =
    !paymentStarted &&
    (pickupQ.isPending || returnQ.isPending || windowMissing(pickupQ.data, pickupWin) || windowMissing(returnQ.data, returnWin));

  const quoteError = quote.error instanceof AuctionRejected ? quote.error.message : null;
  const payError =
    pay.error instanceof AuctionRejected
      ? pay.error.message
      : pay.error
        ? "We couldn't open payment. Try again."
        : null;

  const go = () =>
    pay.mutate(
      {
        ...(locked ? {} : { protection, installation }),
        ...(!paymentStarted && pickupWin ? { pickupSlot: pickupWin } : {}),
        ...(!paymentStarted && returnWin ? { returnSlot: returnWin } : {}),
      },
      {
        onSuccess: ({ url }) => window.location.assign(url),
        onError: () => {
          void pickupQ.refetch();
          void returnQ.refetch();
        },
      },
    );

  return (
    <Dialog open={open} onOpenChange={(o) => !pay.isPending && onOpenChange(o)}>
      <DialogContent
        title="Pay for your rental"
        description="You'll pay on Stripe's secure checkout."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="secondary" disabled={pay.isPending}>
                Not now
              </Button>
            </DialogClose>
            <Button onClick={go} loading={pay.isPending} disabled={(!locked && !q) || windowsNeeded || pickupQ.isError || returnQ.isError}>
              Continue to payment
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="flex items-center gap-2 text-body-md text-foreground" data-testid="pay-pickup-only">
            <Store aria-hidden="true" className="size-5 shrink-0" /> Pickup only. Delivery isn&apos;t available
            for auction rentals yet.
          </p>
          {paymentStarted ? null : (
            <div className="flex flex-col gap-4" data-testid="pay-windows">
              <PickupWindowPicker label="Pickup window" query={pickupQ} value={pickupWin} onChange={setPickupWin} />
              <PickupWindowPicker
                label="Return window"
                query={returnQ}
                value={returnWin}
                onChange={setReturnWin}
                after={startDate === endDate ? pickupWin : null}
              />
            </div>
          )}
          {locked ? (
            <p className="text-body-md text-foreground">
              Payment has started, so extras can&apos;t change. Continue to finish paying.
            </p>
          ) : q ? (
            <>
              <div className="flex flex-col divide-y divide-border">
                {q.offers.installation ? (
                  <SwitchField
                    label="Setup & installation"
                    description={`+${formatCents(q.offers.installation.amountCents)}`}
                    checked={installation}
                    onCheckedChange={setInstallation}
                  />
                ) : null}
                {q.offers.protection ? (
                  <SwitchField
                    label="Damage protection"
                    description={`+${formatCents(q.offers.protection.amountCents)} · covers up to ${formatCents(q.offers.protection.coverageCents)}`}
                    checked={protection}
                    onCheckedChange={setProtection}
                  />
                ) : null}
              </div>
              <LiabilityNote liability={q.liability} />
              <dl className="flex flex-col gap-1 text-body-md">
                {q.lines.map((line) => (
                  <div key={`${line.kind}-${line.label}`} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{line.label}</dt>
                    <dd className="text-foreground">{formatCents(line.amountCents)}</dd>
                  </div>
                ))}
                <div className="flex justify-between gap-3 border-t border-border pt-2">
                  <dt className="text-title-md text-foreground">{q.total.label}</dt>
                  <dd className="text-price-md text-foreground" data-testid="pay-total">
                    {formatCents(q.total.amountCents)}
                  </dd>
                </div>
              </dl>
              <p className="text-label-md text-muted-foreground">
                {q.hold.label} {formatCents(q.hold.amountCents)} · not charged today
              </p>
            </>
          ) : quoteError ? null : (
            <p className="text-body-md text-muted-foreground" role="status">
              Getting your price…
            </p>
          )}
          {quoteError || payError ? (
            <Banner
              tone="error"
              title={payError ?? quoteError}
              action={
                pay.error instanceof AuctionRejected && pay.error.code === "unpaid_balance" ? <PayNowLink /> : undefined
              }
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
