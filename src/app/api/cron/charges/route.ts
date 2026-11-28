import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron/auth";
import { runCharges } from "@/lib/payments/charges";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/cron/charges (Authorization: Bearer CRON_SECRET), every 10 minutes from pg_cron.
 * Expires damage claims, captures settled holds, charges what the hold didn't cover to the saved
 * card (retries; failures end as moved_to_balance). 200 summary · 401 · 500 · 503
 */
export async function POST(request: Request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!db || !stripe) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  try {
    const summary = await runCharges({ db, stripe });
    console.info("cron:charges done", summary);
    return NextResponse.json(summary);
  } catch (err) {
    console.error("cron:charges failed", { err });
    return NextResponse.json({ error: "charges_failed" }, { status: 500 });
  }
}
