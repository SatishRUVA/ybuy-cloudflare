import "server-only";
import { z } from "zod";
import { getPaymentsEnv } from "@/lib/env.server";
import type { RpcClient } from "@/lib/search/service";
import { formatCents } from "@/lib/search/format";

export const BookingEmailSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["booking_confirmed", "payment_refunded"]),
  recipientRole: z.enum(["renter", "owner"]),
  to: z.string().nullable(),
  firstName: z.string().nullable(),
  bookingId: z.uuid(),
  listingTitle: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  quantity: z.number().int(),
  handoff: z.enum(["pickup", "delivery"]),
  totalCents: z.number().int(),
  ownerShareCents: z.number().int(),
  refundCents: z.number().int().nullable(),
});

/** Owner account emails (no booking), e.g. payouts disabled by Stripe. */
export const AccountEmailSchema = z.object({
  id: z.uuid(),
  kind: z.literal("payouts_disabled"),
  recipientRole: z.literal("owner"),
  to: z.string().nullable(),
  firstName: z.string().nullable(),
  pausedListings: z.number().int(),
});

/** Critical in-app events that also go out by email (copy comes from notification_event_map). */
export const NotificationEmailSchema = z.object({
  id: z.uuid(),
  kind: z.literal("notification"),
  recipientRole: z.enum(["renter", "owner"]),
  to: z.string().nullable(),
  firstName: z.string().nullable(),
  bookingId: z.uuid(),
  listingTitle: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  title: z.string(),
  body: z.string(),
  notificationType: z.string(),
});

export const QueuedEmailSchema = z.union([NotificationEmailSchema, BookingEmailSchema, AccountEmailSchema]);
export type QueuedEmail = z.infer<typeof QueuedEmailSchema>;

export type RenderedEmail = { subject: string; text: string; html: string };

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** Plain transactional copy. Amounts are the stored snapshot, formatted only. */
export function renderEmail(e: QueuedEmail, siteUrl: string): RenderedEmail {
  const hello = e.firstName ? `Hi ${e.firstName},` : "Hi,";
  if (e.kind === "notification") {
    const lines = [
      hello,
      `${e.title}: ${e.listingTitle}.`,
      e.body,
      `Details: ${siteUrl.replace(/\/$/, "")}/bookings/${e.bookingId}`,
    ];
    return {
      subject: e.title,
      text: lines.join("\n\n"),
      html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
    };
  }
  if (e.kind === "payouts_disabled") {
    const lines = [
      hello,
      `Stripe has paused payouts to your account, so ${e.pausedListings === 1 ? "your listing is" : `your ${e.pausedListings} listings are`} paused for new bookings and bids. Existing bookings go ahead as planned.`,
      `Finish the steps Stripe asks for and your listings come back automatically: ${siteUrl.replace(/\/$/, "")}/owner/become`,
    ];
    return {
      subject: "Action needed: your payouts are paused",
      text: lines.join("\n\n"),
      html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
    };
  }
  const units = `${e.quantity} ${e.quantity === 1 ? "unit" : "units"}`;
  const when = `${longDate(e.startDate)} to ${longDate(e.endDate)} · ${units} · ${e.handoff}`;
  const link = `${siteUrl.replace(/\/$/, "")}/activity`;
  let subject: string;
  let lines: string[];
  if (e.kind === "payment_refunded") {
    subject = `Refund for ${e.listingTitle}`;
    lines = [
      hello,
      `Your payment for ${e.listingTitle} arrived after your hold on these dates ended, so we couldn't confirm the booking.`,
      `We've refunded ${formatCents(e.refundCents ?? e.totalCents)} to your card. Refunds usually appear in 5–10 business days.`,
      when,
    ];
  } else if (e.recipientRole === "owner") {
    subject = `New booking: ${e.listingTitle}`;
    lines = [
      hello,
      `${e.listingTitle} has been booked and paid.`,
      when,
      `Your share: ${formatCents(e.ownerShareCents)}. It's paid out after you connect your payout account.`,
    ];
  } else {
    subject = `Booking confirmed: ${e.listingTitle}`;
    lines = [hello, `Your booking for ${e.listingTitle} is confirmed.`, when, `Paid: ${formatCents(e.totalCents)}.`];
  }
  lines.push(`Booking reference ${e.bookingId.slice(0, 8)}. Details: ${link}`);
  return {
    subject,
    text: lines.join("\n\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  };
}

const RESEND_URL = "https://api.resend.com/emails";

/** Sends one email through Resend. The idempotency key makes a retried send a no-op. */
export async function sendWithResend(
  apiKey: string,
  msg: RenderedEmail & { from: string; to: string; idempotencyKey: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const res = await fetchFn(RESEND_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "idempotency-key": msg.idempotencyKey,
    },
    body: JSON.stringify({
      from: msg.from,
      to: [msg.to],
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    }),
  });
  const body = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
  if (res.ok && body?.id) return { ok: true, id: body.id };
  return { ok: false, error: `${res.status} ${body?.message ?? ""}`.trim() };
}

/**
 * Sends queued booking emails (confirmation to renter and owner, late-payment refund to renter).
 * claim_notification_emails hands out only what the daily/monthly quota allows (Resend free
 * tier); the rest stays queued for the next run. Without RESEND_API_KEY nothing is claimed.
 */
export async function deliverPendingEmails(
  db: RpcClient,
  opts: { siteUrl: string; fetchFn?: typeof fetch } = { siteUrl: "" },
): Promise<{ sent: number; failed: number; skipped?: "not_configured" }> {
  const env = getPaymentsEnv();
  if (!env.resendApiKey) return { sent: 0, failed: 0, skipped: "not_configured" };
  const { data, error } = await db.rpc("claim_notification_emails", { p_limit: 20 });
  if (error) throw new Error(`claim_notification_emails: ${error.message}`);
  const queued = z.array(QueuedEmailSchema).parse(data ?? []);
  let sent = 0;
  let failed = 0;
  for (const e of queued) {
    const result = e.to
      ? await sendWithResend(
          env.resendApiKey,
          { ...renderEmail(e, opts.siteUrl), from: env.emailFrom, to: e.to, idempotencyKey: `email-${e.id}` },
          opts.fetchFn,
        ).catch((err: unknown) => ({ ok: false as const, error: String(err) }))
      : { ok: false as const, error: "no recipient email" };
    await db.rpc("mark_notification_email", {
      p_id: e.id,
      p_sent: result.ok,
      p_provider_id: result.ok ? result.id : null,
      p_error: result.ok ? null : result.error,
    });
    if (result.ok) sent += 1;
    else {
      failed += 1;
      console.warn("[email] send failed", { id: e.id, kind: e.kind, error: result.error });
    }
  }
  return { sent, failed };
}
