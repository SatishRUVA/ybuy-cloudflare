import { ChevronLeft, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { CancelBookingDialog } from "@/components/booking/cancel-dialog";
import { ExtensionPanel } from "@/components/booking/extension-panel";
import { formatDateSpan } from "@/components/booking/format";
import { ListingWindow } from "@/components/booking/listing-window";
import { ReviewPanel } from "@/components/reviews/review-panel";
import { HandoffPanel } from "@/components/handoff/handoff-panel";
import { PendingActions } from "@/components/dashboard/pending-actions";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { Thumb } from "@/components/dashboard/dash-ui";
import { PageContainer } from "@/components/layout/page-container";
import { Banner } from "@/components/ui/banner";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import { signInUrl } from "@/lib/auth/redirect";
import { BOOKING_STATUS, NEXT_ACTION } from "@/lib/dashboard/format";
import type { BookingDetail } from "@/lib/dashboard/schema";
import { getRenterBookingDetail } from "@/lib/dashboard/service";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { OwnerBookingView } from "./owner-view";

const HANDOFF_STATUSES = new Set([
  "confirmed",
  "ready",
  "in_progress",
  "return_due",
  "overdue",
  "owner_review",
  "completed",
  "no_show",
  "unresolved",
]);

export const metadata: Metadata = { title: "Booking details", robots: { index: false } };
export const dynamic = "force-dynamic";

function Row({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={strong ? "flex justify-between border-t border-border pt-3 text-label-lg" : "flex justify-between text-body-md"}>
      <dt className={strong ? "text-foreground" : "text-muted-foreground"}>{label}</dt>
      <dd className="text-foreground tabular-nums">{formatCents(value)}</dd>
    </div>
  );
}

function Breakdown({ d }: { d: BookingDetail }) {
  const b = d.breakdown;
  const lines: [string, number][] = [
    ["Rental", b.rentalCents],
    ...(b.discountCents > 0 ? ([["Multi-day discount", -b.discountCents]] as [string, number][]) : []),
    ["Service fee", b.serviceFeeCents],
    ...(b.deliveryCents > 0 ? ([["Delivery", b.deliveryCents]] as [string, number][]) : []),
    ...(b.installationCents > 0 ? ([["Installation", b.installationCents]] as [string, number][]) : []),
    ...(b.protectionCents > 0 ? ([["Damage protection", b.protectionCents]] as [string, number][]) : []),
    ["Tax", b.taxCents],
  ];
  return (
    <section aria-labelledby="quote-title" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h2 id="quote-title" className="text-title-md text-foreground">
        {d.confirmedAt ? "What you paid" : "Price breakdown"}
      </h2>
      <dl className="flex flex-col gap-2" data-testid="breakdown">
        {lines.map(([label, cents]) => (
          <Row key={label} label={label} value={cents} />
        ))}
        <Row label="Total" value={b.totalCents} strong />
      </dl>
      <p className="flex gap-2 text-body-md text-muted-foreground" data-testid="hold-note">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        {d.holdCents > 0
          ? `A refundable security hold of ${formatCents(d.holdCents)} is placed on your card before handoff. It is not part of the total above and is released when the item comes back in good condition.`
          : "No security hold applies to this booking."}
      </p>
    </section>
  );
}

function Handoff({ d }: { d: BookingDetail }) {
  return (
    <section aria-labelledby="handoff-title" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4">
      <h2 id="handoff-title" className="text-title-md text-foreground">
        Handoff
      </h2>
      {d.handoff === "pickup" && d.pickup ? (
        d.pickup.addressVisible && d.pickup.address ? (
          <p className="text-body-md text-foreground" data-testid="pickup-address">
            {[
              d.pickup.address.street,
              d.pickup.address.unit,
              d.pickup.address.city,
              [d.pickup.address.region, d.pickup.address.postalCode].filter(Boolean).join(" "),
            ].filter(Boolean).join(", ")}
          </p>
        ) : (
          <>
            {d.pickup.area ? <p className="text-body-md text-foreground">Near {d.pickup.area}</p> : null}
            <p className="text-body-md text-muted-foreground" data-testid="address-hidden">
              The exact pickup address is shown once your booking is confirmed and paid.
            </p>
          </>
        )
      ) : null}
      {d.windows.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {d.windows.map((w) => (
            <li key={`${w.leg}-${w.date}`} className="text-body-md text-foreground">
              {w.leg === "drop_off" ? "Drop-off" : "Return pickup"}: {formatDateSpan(w.date, w.date)},{" "}
              <ListingWindow start={w.start} end={w.end} date={w.date} tz={w.timezone} />
            </li>
          ))}
        </ul>
      ) : null}
      {d.deliveryAddress ? (
        <p className="text-body-md text-muted-foreground">
          Delivering to {d.deliveryAddress.street}
          {d.deliveryAddress.unit ? `, ${d.deliveryAddress.unit}` : ""}, {d.deliveryAddress.postalCode}
        </p>
      ) : null}
      {d.handoff === "pickup" ? (
        <p className="text-body-md text-muted-foreground">Pick up on {formatDateSpan(d.startDate, d.startDate)}.</p>
      ) : null}
      <p className="text-body-md text-muted-foreground">Return on {formatDateSpan(d.endDate, d.endDate)}.</p>
    </section>
  );
}

function Progress({ d }: { d: BookingDetail }) {
  const steps = [
    { label: "Booked", done: true, detail: null },
    { label: "Confirmed", done: Boolean(d.confirmedAt), detail: d.confirmedAt ? <LocalTime iso={d.confirmedAt} /> : null },
    { label: "Picked up", done: ["in_progress", "return_due", "overdue", "owner_review", "completed"].includes(d.status), detail: <>Scheduled {formatDateSpan(d.startDate, d.startDate)}</> },
    { label: "Returned", done: ["owner_review", "completed"].includes(d.status), detail: <>Scheduled {formatDateSpan(d.endDate, d.endDate)}</> },
    { label: "Complete", done: d.status === "completed", detail: null },
  ];
  return (
    <section aria-labelledby="progress-heading" className="rounded-lg border border-border bg-card p-5">
      <h2 id="progress-heading" className="mb-4 text-title-lg">Progress</h2>
      <ol className="flex flex-col gap-3">
        {steps.map((step) => (
          <li key={step.label} className="flex gap-3">
            <span aria-hidden="true" className={step.done ? "mt-1 size-4 shrink-0 rounded-full border-2 border-primary bg-primary" : "mt-1 size-4 shrink-0 rounded-full border-2 border-border"} />
            <div>
              <p className="text-title-md">{step.label}<span className="sr-only">{step.done ? ", completed" : ", not yet completed"}</span></p>
              {step.detail ? <p className="text-body-md text-muted-foreground">{step.detail}</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Renter booking detail. The exact pickup address only comes back for a confirmed, paid booking. */
export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl(`/bookings/${id}`));
  const d = await getRenterBookingDetail(db, id);
  if (!d) return <OwnerBookingView db={db} id={id} />;

  const status = BOOKING_STATUS[d.status];
  const next = NEXT_ACTION[d.nextAction];
  const units = `${d.quantity} ${d.quantity === 1 ? "unit" : "units"}`;
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <ActivityNav current="bookings" />
      <Link href="/activity" className="inline-flex min-h-11 items-center gap-1 text-label-lg text-primary hover:underline">
        <ChevronLeft aria-hidden="true" className="size-5" />
        Your activity
      </Link>
      <div className="flex gap-4">
        <Thumb path={d.photoPath} className="size-24 sm:size-32" />
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="text-headline-md text-foreground">{d.listingTitle}</h1>
          <StatusPill tone={status.tone} icon={status.icon} className="self-start">
            {status.label}
          </StatusPill>
          <p className="text-body-md text-muted-foreground">
            {formatDateSpan(d.startDate, d.endDate)} · {units} · Owner {d.ownerName}
          </p>
          <p className="font-mono text-body-sm text-muted-foreground">
            Reference {d.publicCode ?? d.id.slice(0, 8)}
          </p>
          <a
            href={`/api/bookings/${d.id}/agreement`}
            className="inline-flex min-h-11 w-fit items-center text-label-md text-primary hover:underline"
          >
            Rental agreement{d.termsVersion ? ` · version ${d.termsVersion}` : ""}
          </a>
          {d.confirmedAt ? <Link href={`/bookings/${d.id}/receipt`} className="inline-flex min-h-11 w-fit items-center text-label-md text-primary hover:underline">Receipt</Link> : null}
        </div>
      </div>
      {next ? <p className="text-body-lg text-foreground">{next}</p> : null}
      {HANDOFF_STATUSES.has(d.status) ? (
        <Link href={`/bookings/${d.id}/messages`} className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline">
          Message the owner
        </Link>
      ) : null}
      {d.status === "pending_payment" && d.expiresAt ? (
        <Banner
          tone="warning"
          title={<LocalTime iso={d.expiresAt} prefix="Your dates are held until " />}
          description="Pay before then to confirm the booking."
        />
      ) : null}
      {d.nextAction === "continue_payment" ? <PendingActions bookingId={d.id} canCancel={!d.isAuction} /> : null}
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <Progress d={d} />
          {HANDOFF_STATUSES.has(d.status) ? (
            <HandoffPanel bookingId={d.id} listingId={d.listingId} startDate={d.startDate} endDate={d.endDate} />
          ) : null}
          {["confirmed", "ready", "in_progress"].includes(d.status) ? <ExtensionPanel bookingId={d.id} role="renter" /> : null}
          {d.status === "completed" ? <ReviewPanel bookingId={d.id} /> : null}
          <Handoff d={d} />
          <div className="flex flex-wrap gap-3">
            <Link href={`/help?booking=${d.id}#dispute`} className="inline-flex min-h-11 items-center text-label-lg text-muted-foreground hover:text-foreground">
              Report a problem
            </Link>
            {d.status === "confirmed" || d.status === "ready" ? (
              d.isAuction ? (
                <p className="text-body-md text-muted-foreground" data-testid="cancel-help">Need to cancel? Contact support.</p>
              ) : (
                <CancelBookingDialog bookingId={d.id} role="renter" />
              )
            ) : null}
          </div>
        </div>
        <Breakdown d={d} />
      </div>
    </PageContainer>
  );
}
