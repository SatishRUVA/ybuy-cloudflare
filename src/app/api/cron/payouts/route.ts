import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron/auth";
import { runPayouts } from "@/lib/payments/payouts";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/cron/payouts (Authorization: Bearer CRON_SECRET), every 10 minutes from pg_cron.
 * Sends due owner transfers, reconciles pending ones and backfills charge fees and extension charges.
 * 200 summary · 401 · 500 · 503
 */
export async function POST(request: Request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db || !stripe) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  try {
    const summary = await runPayouts({ db, stripe });
    console.info("cron:payouts done", summary);
    return NextResponse.json(summary);
  } catch (err) {
    console.error("cron:payouts failed", { err });
    return NextResponse.json({ error: "payouts_failed" }, { status: 500 });
  }
}
