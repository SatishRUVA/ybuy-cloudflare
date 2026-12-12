import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PrintReceiptButton } from "@/components/booking/print-receipt-button";
import { PageContainer } from "@/components/layout/page-container";
import { signInUrl } from "@/lib/auth/redirect";
import { bookingLines, extensionLines, refundLabel, totalPaidLine } from "@/lib/receipt/lines";
import { getReceipt } from "@/lib/receipt/service";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Receipt", robots: { index: false } };
export const dynamic = "force-dynamic";

function Row({ label, value, total = false }: { label: string; value: string; total?: boolean }) {
  return <div className={`flex justify-between gap-4 ${total ? "border-t border-border pt-3 text-label-lg" : "text-body-md"}`}>
    <dt>{label}</dt><dd className="shrink-0 tabular-nums">{value}</dd>
  </div>;
}

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getSupabaseServerClient();
  if (!db) throw new Error("Receipt service unavailable");
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect(signInUrl(`/bookings/${id}/receipt`));
  const receipt = await getReceipt(db, id);
  if (!receipt) notFound();
  const paidDate = receipt.paidAt
    ? new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(receipt.paidAt))
    : null;
  const totalPaid = totalPaidLine(receipt);
  const cardName = receipt.cardBrand
    ? receipt.cardBrand.charAt(0).toUpperCase() + receipt.cardBrand.slice(1)
    : "Card";

  return <PageContainer className="max-w-3xl py-8" >
    <article data-receipt className="flex flex-col gap-6 text-foreground">
      <Link href={`/bookings/${id}`} className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline print:hidden">Back to booking</Link>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h1 className="text-headline-lg">Receipt</h1>
          <p className="text-body-md">Reference {receipt.publicCode ?? receipt.id.slice(0, 8)}</p>
        </div>
        <PrintReceiptButton />
      </header>
      <section aria-labelledby="booking-heading" className="flex flex-col gap-2">
        <h2 id="booking-heading" className="text-title-lg">{receipt.item}</h2>
        <p className="text-body-md">Owner {receipt.ownerName}</p>
        <p className="text-body-md">Rental dates: {receipt.startDate} – {receipt.endDate}</p>
        {paidDate ? <p className="text-body-md">Paid {paidDate}</p> : null}
        {receipt.cardLast4 ? <p className="text-body-md">{cardName} ending {receipt.cardLast4}</p> : null}
      </section>
      <section aria-labelledby="price-heading" className="flex flex-col gap-3">
        <h2 id="price-heading" className="text-title-lg">Booking breakdown</h2>
        <dl className="flex flex-col gap-2">
          {bookingLines(receipt.breakdown).map((line) => <Row key={line.label} label={line.label} value={formatCents(line.cents)} />)}
          <Row label="Booking total" value={formatCents(receipt.breakdown.totalCents)} total />
        </dl>
        {receipt.holdCents > 0 && !receipt.holdCaptured ? <p className="text-body-md">Refundable hold (not charged): {formatCents(receipt.holdCents)}</p> : null}
      </section>
      {receipt.extensions.map((extension) => <section key={extension.id} aria-label={`Extension to ${extension.newEndDate}`} className="flex flex-col gap-3">
        <h2 className="text-title-lg">Extension to {extension.newEndDate}</h2>
        <dl className="flex flex-col gap-2">
          {extensionLines(extension).map((line) => <Row key={line.label} label={line.label} value={formatCents(line.cents)} />)}
          <Row label="Extension total" value={extension.chargeClass === "waived" ? "No charge" : formatCents(extension.totalCents)} total />
        </dl>
      </section>)}
      {receipt.unconfirmedExtensionPayments.length > 0 ? <section aria-labelledby="unconfirmed-heading" className="flex flex-col gap-3">
        <h2 id="unconfirmed-heading" className="text-title-lg">Extension refunds</h2>
        {receipt.unconfirmedExtensionPayments.map((payment) => {
          const refund = receipt.refunds.find((r) => r.id === payment.refundId && r.status === "created");
          return <dl key={payment.id} className="flex flex-col gap-2">
            <Row label="Extension payment (not confirmed)" value={formatCents(payment.amountCents)} />
            {refund ? <Row label="Refunded" value={formatCents(-refund.amountCents)} /> : null}
          </dl>;
        })}
      </section> : null}
      {receipt.charges.length > 0 ? <section aria-labelledby="charges-heading" className="flex flex-col gap-3">
        <h2 id="charges-heading" className="text-title-lg">Charges after the rental</h2>
        {receipt.charges.map((charge) => <dl key={charge.id} className="flex flex-col gap-2">
          <Row label={charge.kind === "late_fee" ? "Late fee" : "Damage"} value={formatCents(charge.amountCents)} />
          {charge.fromHoldCents > 0 ? <Row label="From your hold" value={formatCents(charge.fromHoldCents)} /> : null}
          {charge.cardCents > 0 ? <Row label="Charged to your card" value={formatCents(charge.cardCents)} /> : null}
        </dl>)}
      </section> : null}
      {receipt.balancePayments.length > 0 ? <section aria-labelledby="balance-heading" className="flex flex-col gap-3">
        <h2 id="balance-heading" className="text-title-lg">Balance payments</h2>
        <dl className="flex flex-col gap-2">{receipt.balancePayments.map((payment) => <Row key={payment.id} label="Balance payment" value={formatCents(payment.amountCents)} />)}</dl>
      </section> : null}
      {receipt.refunds.some((refund) => refund.status === "pending" || !refund.unconfirmedExtension) ? <section aria-labelledby="refund-heading" className="flex flex-col gap-3">
        <h2 id="refund-heading" className="text-title-lg">Refunds</h2>
        <dl className="flex flex-col gap-2">{receipt.refunds.filter((refund) => refund.status === "created" && !refund.unconfirmedExtension).map((refund) => <Row key={refund.id} label={refundLabel(refund.kind)} value={formatCents(-refund.amountCents)} />)}</dl>
        {receipt.refunds.filter((refund) => refund.status === "pending").map((refund) => <p key={refund.id} className="text-body-md">{refundLabel(refund.kind)} of {formatCents(refund.amountCents)} on the way</p>)}
      </section> : null}
      <dl><Row label={totalPaid.label} value={formatCents(totalPaid.cents)} total /></dl>
    </article>
  </PageContainer>;
}
