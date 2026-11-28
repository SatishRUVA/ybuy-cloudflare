import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { ensureConnectAccount } from "@/lib/payments/connect";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/connect/account → the caller's Stripe Express account, created on first call.
 * Idempotent: later calls return the stored account.
 * 201 { account } created · 200 { account } existing · 401 signed out · 502 connect_failed ·
 * 503 connect_unavailable
 */
export async function POST(request: Request) {
  const reader = await getSupabaseServerClient();
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!reader || !db || !stripe) {
    return json({ error: "connect_unavailable", message: "Payout setup is temporarily unavailable." }, 503);
  }
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to set up payouts." }, 401);

  try {
    const { data: profile } = await db
      .from("profiles")
      .select("first_name, last_name, city, postal_code")
      .eq("id", user.id)
      .maybeSingle();
    const siteUrl = (publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin).replace(/\/$/, "");
    const { account, created } = await ensureConnectAccount(
      { db, stripe },
      {
        id: user.id,
        email: user.email ?? null,
        firstName: profile?.first_name,
        lastName: profile?.last_name,
        phone: user.phone ? `+${user.phone.replace(/^\+/, "")}` : null,
        city: profile?.city,
        postalCode: profile?.postal_code,
        profileUrl: `${siteUrl}/users/${user.id}`,
      },
    );
    console.info("[connect] account", { ownerId: user.id, accountId: account.accountId, created });
    return json({ account }, created ? 201 : 200);
  } catch (err) {
    console.error("[connect] account failed", { ownerId: user.id, err });
    return json({ error: "connect_failed", message: "We couldn't start payout setup. Try again." }, 502);
  }
}
