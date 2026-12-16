import "server-only";
import { z } from "zod";
import { getPaymentsEnv } from "@/lib/env.server";
import type { RpcClient } from "@/lib/search/service";
import { formatCents } from "@/lib/search/format";
import {
  FALLBACK_TIME_ZONE,
  formatCalendarDate,
  formatDateTime,
  formatUtc,
  serverTimeZone,
} from "@/lib/time/format";

export const BookingEmailSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["booking_confirmed", "payment_refunded"]),
  recipientRole: z.enum(["renter", "owner"]),
  to: z.string().nullable(),
  firstName: z.string().nullable(),
  /** Recipient zone (profiles.time_zone) and the listing zone, for times in the copy. */
  timeZone: z.string().nullable().optional(),
  listingTimeZone: z.string().nullable().optional(),
  bookingId: z.uuid(),
  bookingCode: z.string().nullable().optional(),
  termsVersion: z.string().nullable().optional(),
  cardLast4: z.string().nullable().optional(),
  listingTitle: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  quantity: z.number().int(),
  handoff: z.enum(["pickup", "delivery"]),
  totalCents: z.number().int(),
  ownerShareCents: z.number().int(),
  refundCents: z.number().int().nullable(),
  holdExpiresAt: z.string().nullable().optional(),
});

/** Owner account emails (no booking), e.g. payouts disabled by Stripe. */
export const AccountEmailSchema = z.object({
  id: z.uuid(),
  kind: z.literal("payouts_disabled"),
  recipientRole: z.literal("owner"),
  to: z.string().nullable(),
  firstName: z.string().nullable(),
  /** Recipient zone (profiles.time_zone) and the listing zone, for times in the copy. */
  timeZone: z.string().nullable().optional(),
  listingTimeZone: z.string().nullable().optional(),
  pausedListings: z.number().int(),
});

/** Critical in-app events that also go out by email (copy comes from notification_event_map). */
export const NotificationEmailSchema = z.object({
  id: z.uuid(),
  kind: z.literal("notification"),
  recipientRole: z.enum(["renter", "owner"]),
  to: z.string().nullable(),
  firstName: z.string().nullable(),
  /** Recipient zone (profiles.time_zone) and the listing zone, for times in the copy. */
  timeZone: z.string().nullable().optional(),
  listingTimeZone: z.string().nullable().optional(),
  /** Null for owner-level notices (e.g. listings paused for review). */
  bookingId: z.uuid().nullable(),
  bookingCode: z.string().nullable().optional(),
  termsVersion: z.string().nullable().optional(),
  cardLast4: z.string().nullable().optional(),
  listingTitle: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  notificationType: z.string(),
});

export const QueuedEmailSchema = z.union([NotificationEmailSchema, BookingEmailSchema, AccountEmailSchema]);
export type QueuedEmail = z.infer<typeof QueuedEmailSchema>;

export type RenderedEmail = { subject: string; text: string; html: string };

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const longDate = (ymd: string) => formatCalendarDate(ymd, { weekday: true });

/** Staff emails: support-desk zone with abbreviation, plus the exact UTC instant. */
const staffTime = (iso: string) =>
  `${formatDateTime(iso, { tz: FALLBACK_TIME_ZONE, showZone: true, year: true })} (${formatUtc(iso)})`;

/** Plain transactional copy. Amounts are the stored snapshot, formatted only. */
export function renderEmail(e: QueuedEmail, siteUrl: string): RenderedEmail {
  const hello = e.firstName ? `Hi ${e.firstName},` : "Hi,";
  if (e.kind === "notification") {
    const site = siteUrl.replace(/\/$/, "");
    const lines = [
      hello,
      e.listingTitle ? `${e.title}: ${e.listingTitle}.` : `${e.title}.`,
      e.body,
      e.bookingCode ? `Booking reference ${e.bookingCode}.` : null,
      `Details: ${site}${e.notificationType === "callback_no_answer" ? "/help?help=callback" : e.notificationType === "support_reply" ? "/help#requests-h" : e.bookingId ? `/bookings/${e.bookingId}` : "/notifications"}`,
    ].filter((line): line is string => line !== null);
    return {
      subject: e.bookingCode ? `${e.title} (${e.bookingCode})` : e.title,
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
      e.holdExpiresAt
        ? `Your payment for ${e.listingTitle} arrived after your hold on these dates ended (${formatDateTime(e.holdExpiresAt, { tz: serverTimeZone(e.timeZone, e.listingTimeZone), showZone: true })}), so we couldn't confirm the booking.`
        : `Your payment for ${e.listingTitle} arrived after your hold on these dates ended, so we couldn't confirm the booking.`,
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
  const reference = e.bookingCode ?? e.bookingId.slice(0, 8);
  lines.push(`Booking reference ${reference}. Details: ${link}`);
  if (e.cardLast4) lines.push(`Card used: •••• ${e.cardLast4}.`);
  if (e.termsVersion) lines.push(`Rental agreement version ${e.termsVersion}.`);
  return {
    subject: `${subject} · ${reference}`,
    text: lines.join("\n\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  };
}

const RESEND_URL = "https://api.resend.com/emails";
const CUSTOMER_BATCH = 20;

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
  const { data, error } = await db.rpc("claim_notification_emails", { p_limit: CUSTOMER_BATCH });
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
  // Ops alerts and support mail only use the quota left after the queued customer emails
  // (email_slack() in the database), so they can never push a customer email out.
  const ops = await deliverOpsAlerts(db, env.resendApiKey, env.emailFrom, opts);
  const support = await deliverSupportEmails(db, env.resendApiKey, env.emailFrom, opts);
  return { sent: sent + ops.sent + support.sent, failed: failed + ops.failed + support.failed };
}

/** Phase 9d: ops alerts (payout failures, disputes, manual reviews, ...) to ops_alert_email. */
export const OpsAlertSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  ref: z.string(),
  bookingId: z.uuid().nullable(),
  detail: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  to: z.string(),
});
export type OpsAlert = z.infer<typeof OpsAlertSchema>;

export function renderOpsAlert(a: OpsAlert): RenderedEmail {
  const lines = [
    `Alert: ${a.kind}`,
    `Reference: ${a.ref}`,
    ...(a.bookingId ? [`Booking: ${a.bookingId}`] : []),
    `Raised: ${staffTime(a.createdAt)}`,
    `Detail: ${JSON.stringify(a.detail)}`,
    "See docs/api-gaps.md for the steps for this alert.",
  ];
  return {
    subject: `[YBuy ops] ${a.kind} ${a.ref}`,
    text: lines.join("\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
  };
}

/**
 * claim_ops_alert_emails returns nothing unless platform_config.ops_alert_email is set; a failed
 * send is released for the next run (up to 5 tries).
 */
export async function deliverOpsAlerts(
  db: RpcClient,
  apiKey: string,
  from: string,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<{ sent: number; failed: number }> {
  const { data, error } = await db.rpc("claim_ops_alert_emails", {});
  if (error) throw new Error(`claim_ops_alert_emails: ${error.message}`);
  const alerts = z.array(OpsAlertSchema).parse(data ?? []);
  let sent = 0;
  let failed = 0;
  for (const a of alerts) {
    const result = await sendWithResend(
      apiKey,
      { ...renderOpsAlert(a), from, to: a.to, idempotencyKey: `ops-${a.id}` },
      opts.fetchFn,
    ).catch((err: unknown) => ({ ok: false as const, error: String(err) }));
    await db.rpc("mark_ops_alert_email", { p_id: a.id, p_sent: result.ok });
    if (result.ok) sent += 1;
    else {
      failed += 1;
      console.warn("[email] ops alert failed", { id: a.id, kind: a.kind });
    }
  }
  return { sent, failed };
}

/** Phase 10b: contact-form and "Report a problem" messages, emailed to platform_config.support_email. */
export const SupportEmailSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["contact", "problem"]),
  topic: z.string(),
  message: z.string(),
  bookingId: z.uuid().nullable(),
  replyEmail: z.string().nullable(),
  createdAt: z.string(),
  to: z.string(),
});
export type SupportEmail = z.infer<typeof SupportEmailSchema>;

export function renderSupportEmail(m: SupportEmail): RenderedEmail & { replyTo: string | null } {
  const lines = [
    `${m.kind === "problem" ? "Problem report" : "Contact"}: ${m.topic}`,
    `From: ${m.replyEmail ?? "unknown"}`,
    ...(m.bookingId ? [`Booking: ${m.bookingId}`] : []),
    `Sent: ${staffTime(m.createdAt)}`,
    "",
    ...m.message.split("\n"),
  ];
  return {
    subject: `[YBuy support] ${m.kind === "problem" ? "Problem: " : ""}${m.topic}`.slice(0, 150),
    text: lines.join("\n"),
    html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
    replyTo: m.replyEmail,
  };
}

/** A failed send is released for the next run (up to 5 tries). */
export async function deliverSupportEmails(
  db: RpcClient,
  apiKey: string,
  from: string,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<{ sent: number; failed: number }> {
  const { data, error } = await db.rpc("claim_support_emails", {});
  if (error) throw new Error(`claim_support_emails: ${error.message}`);
  const items = z.array(SupportEmailSchema).parse(data ?? []);
  let sent = 0;
  let failed = 0;
  for (const m of items) {
    const { replyTo: _replyTo, ...mail } = renderSupportEmail(m);
    const result = await sendWithResend(
      apiKey,
      { ...mail, from, to: m.to, idempotencyKey: `support-${m.id}` },
      opts.fetchFn,
    ).catch((err: unknown) => ({ ok: false as const, error: String(err) }));
    await db.rpc("mark_support_email", { p_id: m.id, p_sent: result.ok });
    if (result.ok) sent += 1;
    else {
      failed += 1;
      console.warn("[email] support email failed", { id: m.id });
    }
  }
  return { sent, failed };
}
