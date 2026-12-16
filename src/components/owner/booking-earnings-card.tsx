import { LocalTime } from "@/components/ui/local-time";
import { EARNINGS_STATUS, type BookingEarnings } from "@/lib/payments/earnings";
import { formatCents } from "@/lib/search/format";

function Line({ label, cents, minus }: { label: string; cents: number; minus?: boolean }) {
  if (cents === 0) return null;
  return (
    <div className="flex justify-between gap-3 text-body-md">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-foreground">
        {minus ? "−" : ""}
        {formatCents(cents)}
      </dd>
    </div>
  );
}

/** "Your earnings" on the owner booking page: the same amounts as this booking's earnings row. */
export function BookingEarningsCard({ e }: { e: BookingEarnings }) {
  const when = e.transferredAt ? (
    <LocalTime iso={e.transferredAt} variant="date" prefix="Paid out " />
  ) : e.eligibleAt ? (
    <LocalTime iso={e.eligibleAt} variant="date" prefix="Payout due " />
  ) : (
    "Paid out after the return check."
  );
  return (
    <section aria-labelledby="owner-earnings" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5" data-testid="booking-earnings">
      <h2 id="owner-earnings" className="text-title-lg">Your earnings</h2>
      <dl className="flex flex-col gap-2">
        <Line label="Rental" cents={e.rentalCents} />
        <Line label="Delivery" cents={e.deliveryCents} />
        <Line label="Installation" cents={e.installationCents} />
        <Line label="Refunded to renter" cents={e.refundsCents} minus />
        <Line label="Extensions" cents={e.extensionCents} />
        <Line label="Late fees" cents={e.lateFeeCents} />
        <Line label="Damage" cents={e.damageCents} />
        <Line label="Damage waiver" cents={e.waiverCents} />
        <Line label="Stripe fees" cents={e.stripeFeesCents} minus />
        <Line label="Deductions" cents={e.deductionsCents} minus />
        <Line label="Reversed" cents={e.reversedCents} minus />
        <div className="flex justify-between gap-3 border-t border-border pt-3">
          <dt className="text-title-md text-foreground">You get</dt>
          <dd className="text-price-md tabular-nums text-foreground" data-testid="booking-earnings-net">{formatCents(e.netCents)}</dd>
        </div>
      </dl>
      <p className="text-body-sm text-muted-foreground">
        {EARNINGS_STATUS[e.status] ?? e.status} · {when}
      </p>
    </section>
  );
}
