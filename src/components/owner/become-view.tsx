import { CircleCheck, Wallet } from "lucide-react";
import Link from "next/link";
import { PayoutSetupButton } from "@/components/owner/payout-setup";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

type Props = {
  payout: {
    started: boolean;
    detailsSubmitted: boolean;
    payoutsEnabled: boolean;
    requirementsDue: string[];
  };
  draftId: string | null;
  result: "complete" | "pending" | "error" | null;
};

/** /owner/become: one account can rent and own; owning needs payout setup before publishing. */
export function BecomeView({ payout, draftId, result }: Props) {
  const ready = payout.detailsSubmitted && payout.payoutsEnabled;
  const needsMore = payout.started && !ready;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-headline-md text-foreground">Start owning on YBuy</h1>
        <p className="text-body-lg text-muted-foreground">
          Your account already works for renting and owning. Set up payouts once so you can get
          paid, then publish listings. You can draft listings any time before that.
        </p>
      </header>

      {result === "error" ? (
        <Banner
          tone="error"
          title="We couldn't check your payout setup"
          description="Try again in a moment. Your progress with Stripe is saved."
        />
      ) : null}
      {result === "pending" || (result === "complete" && !ready) ? (
        <Banner
          tone="warning"
          title="Payout setup isn't finished yet"
          description="Stripe may still be reviewing your details, or more information is needed. Continue where you left off."
        />
      ) : null}
      {ready ? (
        <Banner
          tone="success"
          title="Payouts are ready"
          description="You can publish listings now."
        />
      ) : null}

      <section
        aria-labelledby="payouts-title"
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
      >
        <div className="flex items-start gap-3">
          <Wallet aria-hidden="true" className="mt-0.5 size-6 text-primary" />
          <div className="flex flex-col gap-1">
            <h2 id="payouts-title" className="text-title-md text-foreground">
              Payouts with Stripe
            </h2>
            <p className="text-body-md text-muted-foreground">
              Stripe collects your identity and bank details. YBuy never sees your bank
              information. Rental money is sent to you after each handoff.
            </p>
          </div>
        </div>
        {ready ? (
          <p className="flex items-center gap-2 text-body-md text-success-foreground">
            <CircleCheck aria-hidden="true" className="size-5" />
            Details submitted · Payouts enabled
          </p>
        ) : (
          <PayoutSetupButton
            label={needsMore ? "Continue payout setup" : "Set up payouts"}
          />
        )}
        {needsMore && payout.requirementsDue.length > 0 ? (
          <p className="text-body-md text-muted-foreground">
            Stripe still needs {payout.requirementsDue.length} item
            {payout.requirementsDue.length === 1 ? "" : "s"} from you.
          </p>
        ) : null}
      </section>

      <div className="flex flex-col gap-3 sm:flex-row">
        {draftId ? (
          <Button asChild>
            <Link href={`/owner/listings/${draftId}/edit?step=review`}>Continue your draft</Link>
          </Button>
        ) : null}
        <Button asChild variant={draftId ? "secondary" : "primary"}>
          <Link href="/owner/listings/new">List an item</Link>
        </Button>
      </div>
    </div>
  );
}
