import Link from "next/link";
import { StripeDashboardButton } from "@/components/owner/stripe-dashboard-button";
import { Banner } from "@/components/ui/banner";
import type { PayoutAccount } from "@/lib/payments/connect";

export function TaxFormsSection({ payoutAccount }: { payoutAccount: PayoutAccount }) {
  return (
    <section aria-labelledby="tax-forms-h" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h2 id="tax-forms-h" className="text-title-lg text-foreground">Tax forms</h2>
      <p className="text-body-md text-muted-foreground">Tax forms for your earnings are issued by Stripe.</p>
      {payoutAccount.requirementsDue.length > 0 ? (
        <Banner
          tone="warning"
          title="Stripe needs more information"
          description={<Link href="/owner/become" className="inline-flex min-h-11 items-center text-primary hover:underline">Continue payout setup</Link>}
        />
      ) : null}
      <StripeDashboardButton />
    </section>
  );
}
