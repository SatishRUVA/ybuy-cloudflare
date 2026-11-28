import "server-only";
import { NextResponse } from "next/server";
import testUsers from "../../../scripts/seed/test-users.json";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { devSwitcherEnabled, isTestEmail } from "./switcher-guard";

// Marker proven absent from production builds by scripts/verify-dev-mock-guard.mjs.
export const SWITCH_MARKER = "ybuy-dev-switcher-do-not-ship";

export const DEV_ACCOUNTS = testUsers.accounts;

/** Signs the browser in as a seeded test user: admin-generated link, verified at once. */
export async function handleSwitch(request: Request): Promise<NextResponse> {
  // Re-check every condition at request time (the route's own gate is only build-time pruning).
  if (!devSwitcherEnabled()) return new NextResponse(null, { status: 404 });
  const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
  const email = body?.email;
  if (!isTestEmail(email) || !DEV_ACCOUNTS.some((a) => a.email === email.toLowerCase())) {
    return NextResponse.json({ error: "not_a_test_account" }, { status: 400 });
  }
  const admin = getSupabaseAdminClient();
  const supabase = await getSupabaseServerClient();
  if (!admin || !supabase) return NextResponse.json({ error: "supabase_not_configured" }, { status: 500 });

  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const tokenHash = link.data?.properties?.hashed_token;
  if (link.error || !tokenHash) {
    return NextResponse.json({ error: "link_failed", message: link.error?.message }, { status: 500 });
  }
  const verified = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
  if (verified.error) {
    return NextResponse.json({ error: "verify_failed", message: verified.error.message }, { status: 500 });
  }
  console.info(`[dev-switcher] switched to ${email} at ${new Date().toISOString()}`);
  return NextResponse.json({ ok: true, email });
}
