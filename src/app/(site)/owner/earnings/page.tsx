import { Banknote, CalendarClock, CircleDollarSign, PauseCircle, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { formatDateSpan } from "@/components/booking/format";
import { DashHeader, Pager } from "@/components/dashboard/dash-ui";
import { SectionNav } from "@/components/dashboard/section-nav";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { PageContainer } from "@/components/layout/page-container";
import { StripeDashboardButton } from "@/components/owner/stripe-dashboard-button";
import { EarningsByItem, EarningsChart } from "@/components/owner/earnings-history";
import { TaxFormsSection } from "@/components/owner/tax-forms-section";
import { LocalTime } from "@/components/ui/local-time";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { signInUrl } from "@/lib/auth/redirect";
import { getPayoutAccount } from "@/lib/payments/connect";
import {
  EARNINGS_STATUS,
  EarningsPageSchema,
  EarningsSummarySchema,
  EarningsTabSchema,
  type EarningsDeduction,
  type EarningsRow,
  type EarningsTab,
} from "@/lib/payments/earnings";
import { loadEarningsHistory } from "@/lib/payments/owner-data";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: "Earnings · Owning", robots: { index: false } };
export const dynamic = "force-dynamic";

const TABS: Record<EarningsTab, { label: string; empty: string }> = {
  pending: { label: "Upcoming", empty: "Paid bookings that haven't finished yet appear here." },
  scheduled: { label: "Scheduled", empty: "Earnings waiting for their payout date appear here." },
  paid: { label: "Paid out", empty: "Payouts sent to your bank account appear here." },
  on_hold: { label: "On hold", empty: "Nothing is on hold." },
};

const STATUS = EARNINGS_STATUS;

const DEDUCTION: Record<EarningsDeduction["kind"], string> = {
  cancellation_fee: "Cancellation fee",
  chargeback_recovery: "Chargeback recovery",
  renter_balance_offset: "Unpaid renter balance",
  refund_recovery: "Refund after payout",
};

function Tile({ icon: Icon, label, value, note }: { icon: typeof Banknote; label: string; value: number; note?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4 shadow-card">
      <span className="flex items-center gap-2 text-label-md text-muted-foreground">
        <Icon aria-hidden="true" className="size-4" />
        {label}
      </span>
      <span className="text-headline-md text-foreground tabular-nums" data-testid={`earnings-${label}`}>
        {formatCents(value)}
      </span>
      {note ? <span className="text-body-sm text-muted-foreground">{note}</span> : null}
    </div>
  );
}

function Line({ label, cents, minus }: { label: string; cents: number; minus?: boolean }) {
  if (cents === 0) return null;
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-foreground">
        {minus ? "−" : ""}
        {formatCents(cents)}
      </dd>
    </div>
  );
}

function BookingEarnings({ r }: { r: EarningsRow }) {
  const when = r.transferredAt ? (
    <LocalTime iso={r.transferredAt} prefix="Paid " />
  ) : r.eligibleAt ? (
    <LocalTime iso={r.eligibleAt} prefix="Due " />
  ) : null;
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 shadow-card" data-testid="earnings-row">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-title-md text-foreground">{r.title}</h3>
        <span className="text-label-md text-muted-foreground">{STATUS[r.status] ?? r.status}</span>
      </div>
      <p className="text-body-md text-muted-foreground">
        {formatDateSpan(r.startDate, r.endDate)}
        {r.renterFirstName ? ` · ${r.renterFirstName}` : ""}
        {when ? <> · {when}</> : null}
      </p>
      <dl className="flex flex-col gap-1 text-body-md">
        <Line label="Rental share" cents={r.grossCents} />
        <Line label="Refunded to renter" cents={r.refundsCents} minus />
        <Line label="Late fees" cents={r.lateFeeCents} />
        <Line label="Damage" cents={r.damageCents} />
        <Line label="Damage waiver" cents={r.waiverCents} />
        <Line label="Stripe fees" cents={r.stripeFeesCents} minus />
        <Line label="Deductions" cents={r.deductionsCents} minus />
        <Line label="Reversed" cents={r.reversedCents} minus />
        <div className="flex justify-between gap-3 border-t border-border pt-2">
          <dt className="text-title-md text-foreground">Net</dt>
          <dd className="text-price-md tabular-nums text-foreground" data-testid="earnings-net">
            {formatCents(r.netCents)}
          </dd>
        </div>
      </dl>
    </article>
  );
}

/** Owner earnings. Every amount and bucket comes from owner_earnings_summary / _bookings. */
export default async function OwnerEarningsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const tab = EarningsTabSchema.catch("pending").parse(sp.tab);
  const page = Math.max(1, Math.min(Number.parseInt(sp.page ?? "1", 10) || 1, 1000));
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/owner/earnings"));
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error("Connect service unavailable");

  const [s, p, payoutAccount, history] = await Promise.all([
    db.rpc("owner_earnings_summary"),
    db.rpc("owner_earnings_bookings", { p_tab: tab, p_page: page }),
    getPayoutAccount(admin, user.id),
    loadEarningsHistory(db),
  ]);
  if (s.error || p.error) throw new Error("earnings unavailable");
  const summary = EarningsSummarySchema.parse(s.data);
  const rows = EarningsPageSchema.parse(p.data);
  const href = (t: EarningsTab, n = 1) => `/owner/earnings?tab=${t}${n > 1 ? `&page=${n}` : ""}`;

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <DashHeader title="Earnings" intro="What you've earned, what's on the way and what's been paid out." showMode={false} />
        {summary.payoutsEnabled ? <StripeDashboardButton /> : null}
      </div>
      <ActivityNav current="earnings" />

      {summary.cancelReview ? (
        <Banner
          tone="error"
          title="Your listings are paused for review"
          description="You've cancelled several bookings recently. Our team will review your account; existing bookings are kept."
        />
      ) : null}
      {!summary.payoutsEnabled ? (
        <Banner
          tone="warning"
          title="Payouts aren't enabled yet"
          description="Earnings are kept for you and sent once payout setup is finished."
          action={
            <Button asChild size="sm">
              <Link href="/owner/become">Finish payout setup</Link>
            </Button>
          }
        />
      ) : null}

      <section aria-label="Earnings summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={CalendarClock} label="Upcoming" value={summary.pendingCents} />
        <Tile
          icon={Wallet}
          label="Scheduled"
          value={summary.scheduledCents + summary.accruingCents}
          note={summary.nextEligibleAt ? <LocalTime iso={summary.nextEligibleAt} prefix="Next payout " /> : undefined}
        />
        <Tile icon={PauseCircle} label="On hold" value={summary.onHoldCents} />
        <Tile
          icon={CircleDollarSign}
          label="Paid out"
          value={summary.paidCents}
          note={`${formatCents(summary.paidLast30Cents)} in the last 30 days`}
        />
      </section>

      {rows.deductions.length > 0 ? (
        <section aria-label="Deductions" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4">
          <h2 className="text-title-md text-foreground">
            Deductions from future payouts · {formatCents(summary.deductionsCents)}
          </h2>
          <ul className="flex flex-col gap-1 text-body-md" data-testid="earnings-deductions">
            {rows.deductions.map((d) => (
              <li key={d.id} className="flex justify-between gap-3">
                <span className="text-muted-foreground">
                  {DEDUCTION[d.kind]} · <LocalTime iso={d.createdAt} />
                </span>
                <span className="tabular-nums text-foreground">−{formatCents(d.remainingCents)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-3">
      <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
      {history ? <EarningsChart h={history} /> : null}
      <h2 className="text-title-lg">Payouts</h2>
      <SectionNav
        label="Earnings tabs"
        current={tab}
        items={EarningsTabSchema.options.map((t) => ({ id: t, label: TABS[t].label, href: href(t) }))}
      />
      <section aria-label={TABS[tab].label} className="flex flex-col gap-4">
        {rows.rows.length === 0 ? (
          <EmptyState icon={Banknote} title={`Nothing ${TABS[tab].label.toLowerCase()}`} description={TABS[tab].empty} />
        ) : tab === "paid" ? (
          <>
            <div className="hidden overflow-hidden rounded-lg border border-border bg-card sm:block">
              <table className="w-full text-left text-body-md">
                <thead className="border-b border-border text-muted-foreground">
                  <tr><th scope="col" className="p-4">Date</th><th scope="col" className="p-4">For</th><th scope="col" className="p-4 text-right">Amount</th></tr>
                </thead>
                <tbody>
                  {rows.rows.map((r) => (
                    <tr key={r.bookingId} className="border-b border-border last:border-0">
                      <td className="p-4 align-top">{r.transferredAt ? <LocalTime iso={r.transferredAt} /> : null}</td>
                      <td className="p-4">
                        <details>
                          <summary className="min-h-11 cursor-pointer text-label-lg">{r.title}</summary>
                          <BookingEarnings r={r} />
                        </details>
                      </td>
                      <td className="p-4 text-right align-top tabular-nums">{formatCents(r.netCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="flex flex-col gap-4 sm:hidden">
              {rows.rows.map((r) => <li key={r.bookingId}><BookingEarnings r={r} /></li>)}
            </ul>
          </>
        ) : (
          <ul className="flex flex-col gap-4">
            {rows.rows.map((r) => (
              <li key={r.bookingId}>
                <BookingEarnings r={r} />
              </li>
            ))}
          </ul>
        )}
        <Pager page={rows.page} total={rows.total} hrefFor={(n) => href(tab, n)} />
      </section>
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        {history ? <EarningsByItem h={history} /> : null}
        {payoutAccount ? <TaxFormsSection payoutAccount={payoutAccount} /> : null}
      </div>
      </div>
    </PageContainer>
  );
}
