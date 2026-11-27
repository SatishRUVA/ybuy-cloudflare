import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { reconcilePayments } from "@/lib/payments/events";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * POST /api/cron/reconcile-payments (Authorization: Bearer CRON_SECRET). Run every 5 minutes by
 * Supabase pg_cron + pg_net (see the _extension_ payments migration). Checks pending_payment
 * bookings against Stripe, expires stale sessions, retries refunds and sends queued emails.
 */
export async function POST(request: Request) {
  const env = getPaymentsEnv();
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!env.cronSecret || !sameSecret(token, env.cronSecret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db || !stripe) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  try {
    const summary = await reconcilePayments({
      db,
      stripe,
      siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
    });
    console.info("[reconcile] done", summary);
    return NextResponse.json(summary);
  } catch (err) {
    console.error("[reconcile] failed", { err });
    return NextResponse.json({ error: "reconcile_failed" }, { status: 500 });
  }
}
