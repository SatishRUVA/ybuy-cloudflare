import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron/auth";
import { runHolds } from "@/lib/payments/holds";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/cron/holds (Authorization: Bearer CRON_SECRET), every minute from pg_cron. Places
 * holds that are due, renews holds before capture_before, cancels released or replaced holds and
 * logs reminder events. 200 summary · 401 · 500 · 503
 */
export async function POST(request: Request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db || !stripe) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  try {
    const summary = await runHolds({ db, stripe });
    console.info("[cron:holds] done", summary);
    return NextResponse.json(summary);
  } catch (err) {
    console.error("[cron:holds] failed", { err });
    return NextResponse.json({ error: "holds_failed" }, { status: 500 });
  }
}
