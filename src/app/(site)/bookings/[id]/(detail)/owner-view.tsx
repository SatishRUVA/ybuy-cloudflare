import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { CancelBookingDialog } from "@/components/booking/cancel-dialog";
import { ExtensionPanel } from "@/components/booking/extension-panel";
import { formatDateSpan } from "@/components/booking/format";
import { ReviewPanel } from "@/components/reviews/review-panel";
import { HandoffPanel } from "@/components/handoff/handoff-panel";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { PageContainer } from "@/components/layout/page-container";
import { StatusPill } from "@/components/ui/status-pill";
import { BOOKING_STATUS } from "@/lib/dashboard/format";
import type { DashboardBookingStatus } from "@/lib/dashboard/schema";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

const Row = z.object({
  id: z.uuid(),
  public_code: z.string().nullable(),
  terms_version: z.string().nullable(),
  listing_id: z.uuid(),
  status: z.string(),
  start_date: z.string(),
  end_date: z.string(),
  quantity: z.number().int(),
  listings: z.object({ title: z.string() }).nullable(),
});

/**
 * The owner's side of /bookings/[id]: only the handoff. The renter's price breakdown and
 * address stay on the renter's page; row-level security limits this read to the two parties.
 */
export async function OwnerBookingView({ db, id }: { db: Db; id: string }) {
  const { data, error } = await db
    .from("bookings")
    .select("id, public_code, terms_version, listing_id, status, start_date, end_date, quantity, listings(title)")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Owner booking unavailable: ${error.message}`);
  const parsed = Row.safeParse(data);
  if (!parsed.success) notFound();
  const b = parsed.data;
  const status = BOOKING_STATUS[b.status as DashboardBookingStatus];
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <ActivityNav current="bookings" />
      <Link
        href="/owner"
        className="inline-flex min-h-11 items-center gap-1 text-label-lg text-primary hover:underline"
      >
        <ChevronLeft aria-hidden="true" className="size-5" />
        Your listings
      </Link>
      <div className="flex flex-col gap-2">
        <h1 className="text-headline-md text-foreground">{b.listings?.title ?? "Booking"}</h1>
        {status ? (
          <StatusPill tone={status.tone} icon={status.icon} className="self-start">
            {status.label}
          </StatusPill>
        ) : null}
        <p className="text-body-md text-muted-foreground">
          {formatDateSpan(b.start_date, b.end_date)} · {b.quantity} {b.quantity === 1 ? "unit" : "units"}
        </p>
        <p className="font-mono text-body-sm text-muted-foreground">
          Reference {b.public_code ?? b.id.slice(0, 8)}
        </p>
        <a
          href={`/api/bookings/${b.id}/agreement`}
          className="inline-flex min-h-11 w-fit items-center text-label-md text-primary hover:underline"
        >
          Rental agreement{b.terms_version ? ` · version ${b.terms_version}` : ""}
        </a>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <section aria-labelledby="owner-progress" className="rounded-lg border border-border bg-card p-5">
            <h2 id="owner-progress" className="mb-4 text-title-lg">Progress</h2>
            <ol className="flex flex-col gap-3">
              {[
                { label: "Booked", done: true },
                { label: "Confirmed", done: ["confirmed", "ready", "in_progress", "return_due", "overdue", "owner_review", "completed"].includes(b.status) },
                { label: "Picked up", done: ["in_progress", "return_due", "overdue", "owner_review", "completed"].includes(b.status), detail: `Scheduled ${formatDateSpan(b.start_date, b.start_date)}` },
                { label: "Returned", done: ["owner_review", "completed"].includes(b.status), detail: `Scheduled ${formatDateSpan(b.end_date, b.end_date)}` },
                { label: "Complete", done: b.status === "completed" },
              ].map((step) => (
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
          <HandoffPanel bookingId={b.id} listingId={b.listing_id} startDate={b.start_date} endDate={b.end_date} />
          {["confirmed", "ready", "in_progress"].includes(b.status) ? <ExtensionPanel bookingId={b.id} role="owner" /> : null}
          {b.status === "completed" ? <ReviewPanel bookingId={b.id} /> : null}
          <section aria-labelledby="owner-handoff" className="rounded-lg border border-border bg-card p-5">
            <h2 id="owner-handoff" className="mb-3 text-title-lg">Handoff</h2>
            <p className="text-body-md">Pickup: {formatDateSpan(b.start_date, b.start_date)}</p>
            <p className="text-body-md">Return: {formatDateSpan(b.end_date, b.end_date)}</p>
          </section>
          <div className="flex flex-wrap gap-3">
            <Link href={`/bookings/${b.id}/messages`} className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline">Message the renter</Link>
            <Link href={`/help?booking=${b.id}#dispute`} className="inline-flex min-h-11 items-center text-label-lg text-muted-foreground hover:text-foreground">Report a problem</Link>
            {b.status === "confirmed" || b.status === "ready" ? <CancelBookingDialog bookingId={b.id} role="owner" /> : null}
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
