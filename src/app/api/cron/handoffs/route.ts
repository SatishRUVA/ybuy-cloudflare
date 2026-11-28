import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron/auth";
import { publicEnv } from "@/lib/env";
import { deliverPendingEmails } from "@/lib/notifications/email";
import { refundPayment } from "@/lib/payments/events";
import { ReconcileCandidatesSchema } from "@/lib/payments/schema";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/cron/handoffs (Authorization: Bearer CRON_SECRET), every minute from pg_cron.
 * Advances booking states (hold deadline → no-show, return due, overdue, review done, missed
 * legs), expires reschedule proposals, auto-assigns windows, then sends the refunds those queued
 * (reconciliation retries any that fail). 200 summary · 401 · 500 · 503
 */
export async function POST(request: Request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db || !stripe) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const step = async (fn: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as unknown;
  };
  try {
    const states = await step("advance_booking_states", { p_limit: 200 });
    const unreported = await step("advance_unresolved_handoffs", { p_limit: 100 });
    const reschedulesExpired = await step("expire_reschedules");
    const windows = await step("autoassign_windows", { p_limit: 50 });
    const candidates = ReconcileCandidatesSchema.parse(await step("payment_reconcile_candidates", { p_limit: 50 }));
    const deps = { db, stripe, siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin };
    let refunds = 0;
    for (const r of candidates.refunds) if (await refundPayment(deps, r)) refunds += 1;
    const reminders = await step("log_handoff_reminders");
    const reviewsRevealed = await step("reveal_due_reviews", { p_limit: 100 });
    const requestsExpired = await step("expire_item_requests");
    const emails = await deliverPendingEmails(db, { siteUrl: deps.siteUrl });
    const summary = { states, unreported, reschedulesExpired, windows, refunds, reminders, reviewsRevealed, requestsExpired, emails };
    console.info("cron:handoffs done", summary);
    return NextResponse.json(summary);
  } catch (err) {
    console.error("cron:handoffs failed", { err });
    return NextResponse.json({ error: "handoffs_failed" }, { status: 500 });
  }
}
