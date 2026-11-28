import { NextResponse } from "next/server";
import { listBalances } from "@/lib/payments/balances";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * GET /api/payments/balances → the signed-in renter's open balances (server amounts) and whether
 * each can be deducted from their own upcoming payouts.
 * 200 { totalCents, offsetAvailableCents, items } · 401 · 502 · 503
 */
export async function GET() {
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "payments_unavailable", message: "Payments are temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to see what you owe." }, 401);
  try {
    return json(await listBalances(db));
  } catch (err) {
    console.error("[balances] list failed", { err });
    return json({ error: "failed", message: "Something went wrong. Try again." }, 502);
  }
}
