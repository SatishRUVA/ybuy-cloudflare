import { CircleCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DashHeader, cardClass } from "@/components/dashboard/dash-ui";
import { PageContainer } from "@/components/layout/page-container";
import { BalanceActions } from "@/components/payments/balance-actions";
import { Banner } from "@/components/ui/banner";
import { EmptyState } from "@/components/ui/empty-state";
import { signInUrl } from "@/lib/auth/redirect";
import { LocalTime } from "@/components/ui/local-time";
import { listBalances } from "@/lib/payments/balances";
import { PAY_NOW_URL } from "@/lib/payments/pay-now";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Payments due", robots: { index: false } };
export const dynamic = "force-dynamic";

const KIND = { late_fee: "Late fee", damage: "Damage" } as const;

/**
 * Phase 9d: open renter balances. A charge on a past rental the card couldn't cover lands here;
 * while one is open the server refuses new bookings, bids and auction payments.
 */
export default async function PaymentsDuePage({ searchParams }: { searchParams: Promise<{ paid?: string }> }) {
  const sp = await searchParams;
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl(PAY_NOW_URL));
  const balances = await listBalances(db);

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <DashHeader title="Payments due" intro="Charges from past rentals that your card couldn't cover." />
      {sp.paid === "1" && balances.items.length > 0 ? (
        <Banner
          tone="info"
          title="Payment received"
          description="We're confirming it with your bank. This page updates in a moment."
        />
      ) : null}
      {balances.items.length === 0 ? (
        <EmptyState
          icon={CircleCheck}
          title="Nothing due"
          description="You're all paid up. You can book, bid and pay for auctions."
          action={<Link href="/search" className="text-label-lg text-primary hover:underline">Browse rentals</Link>}
        />
      ) : (
        <>
          <p className="text-title-md text-foreground tabular-nums" data-testid="balance-total">
            Total due {formatCents(balances.totalCents)}
          </p>
          <ul className="flex flex-col gap-4" aria-label="Unpaid balances">
            {balances.items.map((b) => (
              <li key={b.id} className={cardClass} data-testid="balance-item">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <h2 className="text-title-md text-foreground">
                    {KIND[b.kind]}: {b.listingTitle}
                  </h2>
                  <p className="text-label-lg text-foreground tabular-nums">{formatCents(b.remainingCents)}</p>
                  <p className="text-body-sm text-muted-foreground">
                    <LocalTime iso={b.createdAt} prefix="Due since " /> ·{" "}
                    <Link href={`/bookings/${b.bookingId}`} className="text-primary underline underline-offset-4">
                      View booking
                    </Link>
                  </p>
                  {b.canOffset ? (
                    <p className="text-body-sm text-muted-foreground">
                      Your upcoming payouts cover this, so you can deduct it from them instead.
                    </p>
                  ) : null}
                  <BalanceActions balanceId={b.id} canOffset={b.canOffset} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </PageContainer>
  );
}
