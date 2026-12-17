import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env";
import { prepareStaffMfa, recordStaffSignIn, verifyStaffMfa } from "@/lib/api/staff-auth";
import { getSupabaseServerClient } from "@/lib/supabase/server";

// Marker proven absent from production builds by scripts/verify-dev-mock-guard.mjs.
export const DEMO_LOGIN_MARKER = "ybuy-demo-login-do-not-ship";

const ACCOUNTS = {
  renter: { email: "renter@demo.test", next: "/activity", staff: false },
  owner: { email: "owner@demo.test", next: "/owner", staff: false },
  // Staff apps: the mock accepts any six-digit authenticator code, so sign-in finishes in one click.
  agent: { email: "agent@demo.test", next: "/support", staff: true },
  supervisor: { email: "admin@demo.test", next: "/supervisor", staff: true },
  admin: { email: "superadmin@demo.test", next: "/admin", staff: true },
} as const;
type DemoAccount = keyof typeof ACCOUNTS;

/** One-click demo sign-in: runs the real email-code flow against the e2e mock Supabase. */
export async function handleDemoLogin(request: NextRequest): Promise<NextResponse> {
  const as = request.nextUrl.searchParams.get("as");
  if (!as || !(as in ACCOUNTS)) return new NextResponse("Unknown demo account", { status: 400 });
  const { email, next, staff } = ACCOUNTS[as as DemoAccount];
  const supabase = await getSupabaseServerClient();
  const mock = publicEnv.NEXT_PUBLIC_SUPABASE_URL;
  if (!supabase || !mock) return new NextResponse("Supabase is not configured", { status: 500 });

  const sent = await supabase.auth.signInWithOtp({
    email,
    options: { captchaToken: "XXXX.DUMMY.TOKEN.XXXX" },
  });
  if (sent.error) return new NextResponse(`Demo login failed: ${sent.error.message}`, { status: 500 });
  const mail = await fetch(`${mock}/__mock/last-email?to=${encodeURIComponent(email)}`);
  if (!mail.ok) return new NextResponse("Demo login needs `pnpm demo` (mock Supabase)", { status: 500 });
  const { token } = (await mail.json()) as { token: string };
  const verified = await supabase.auth.verifyOtp({ email, token, type: "email" });
  if (verified.error) return new NextResponse(`Demo login failed: ${verified.error.message}`, { status: 500 });
  if (staff) {
    try {
      const factor = await prepareStaffMfa(supabase);
      await verifyStaffMfa(supabase, factor.factorId, "123456");
      await recordStaffSignIn(supabase);
    } catch (err) {
      return new NextResponse(`Demo staff sign-in failed: ${err instanceof Error ? err.message : String(err)}`, { status: 500 });
    }
  }
  return NextResponse.redirect(new URL(next, request.nextUrl.origin), 303);
}
