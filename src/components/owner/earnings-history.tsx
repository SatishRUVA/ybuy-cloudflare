import { formatCents } from "@/lib/search/format";
import type { EarningsHistory } from "@/lib/payments/earnings";

const monthLabel = (ym: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1)),
  );

/** Paid out per month (profile time zone), one series, value labelled on each bar. */
export function EarningsChart({ h }: { h: EarningsHistory }) {
  const max = Math.max(1, ...h.months.map((m) => m.paidOutCents));
  return (
    <section aria-labelledby="earnings-chart" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5" data-testid="earnings-chart">
      <h2 id="earnings-chart" className="text-title-lg">Last {h.months.length} months</h2>
      <ol aria-label="Paid out by month" className="flex items-end gap-3">
        {h.months.map((m) => (
          <li key={m.month} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${monthLabel(m.month)}: ${formatCents(m.paidOutCents)}`}>
            <span className="text-body-sm tabular-nums text-muted-foreground">
              <span className="sr-only">{monthLabel(m.month)}: </span>
              {formatCents(m.paidOutCents)}
            </span>
            <svg aria-hidden="true" viewBox="0 0 12 120" preserveAspectRatio="none" className="h-30 w-full max-w-12">
              {(() => {
                const h = Math.max(2, Math.round((m.paidOutCents / max) * 120));
                return <rect x="0" y={120 - h} width="12" height={h} rx="1" className="fill-primary group-hover:fill-primary-strong" />;
              })()}
            </svg>
            <span aria-hidden="true" className="text-body-sm text-muted-foreground">{monthLabel(m.month)}</span>
          </li>
        ))}
      </ol>
      <p className="text-body-sm text-muted-foreground">Payouts sent to your bank, less any reversals.</p>
    </section>
  );
}

/** Lifetime paid out per item. */
export function EarningsByItem({ h }: { h: EarningsHistory }) {
  return (
    <section aria-labelledby="earnings-by-item" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5" data-testid="earnings-by-item">
      <h2 id="earnings-by-item" className="text-title-lg">By item</h2>
      {h.items.length === 0 ? (
        <p className="text-body-md text-muted-foreground">Items appear here after their first payout.</p>
      ) : (
        <dl className="flex flex-col gap-3">
          {h.items.map((i) => (
            <div key={i.listingId} className="flex justify-between gap-3 text-body-md">
              <dt>
                <span className="text-foreground">{i.title}</span>
                <span className="block text-body-sm text-muted-foreground">{i.bookings} {i.bookings === 1 ? "rental" : "rentals"}</span>
              </dt>
              <dd className="tabular-nums text-foreground">{formatCents(i.paidOutCents)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
