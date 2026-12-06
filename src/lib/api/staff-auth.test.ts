// @vitest-environment jsdom
import type { SupabaseClient } from "@supabase/supabase-js";
import { readStaffSession, recordStaffSignIn, sendStaffEmailCode, signInStaffWithGoogle } from "./staff-auth";

const USER = "00000000-0000-4000-8000-000000000040";

function fakeClient(opts: {
  user?: { id: string; email: string } | null;
  aal?: { currentLevel: string } | null;
  data?: unknown;
  rpcError?: { message: string };
}) {
  const rpc = vi.fn(async () => ({ data: opts.data ?? null, error: opts.rpcError ?? null }));
  const supabase = {
    auth: {
      getUser: async () => ({ data: { user: opts.user ?? null }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: opts.aal ?? null, error: null }),
      },
    },
    rpc,
  };
  return { supabase: supabase as unknown as SupabaseClient, rpc };
}

it("returns ready with the database role and the verified email", async () => {
  const { supabase } = fakeClient({
    user: { id: USER, email: "admin@ybuy.test" },
    aal: { currentLevel: "aal2" },
    data: {
      userId: USER,
      role: "admin",
      status: "active",
      refundLimitCents: 20000,
      refundDailyLimitCents: 100000,
    },
  });
  await expect(readStaffSession(supabase)).resolves.toEqual({
    kind: "ready",
    session: {
      userId: USER,
      role: "admin",
      status: "active",
      refundLimitCents: 20000,
      refundDailyLimitCents: 100000,
      email: "admin@ybuy.test",
    },
  });
});

it("requires MFA before consulting staff membership", async () => {
  const { supabase, rpc } = fakeClient({
    user: { id: USER, email: "admin@ybuy.test" },
    aal: { currentLevel: "aal1" },
  });
  await expect(readStaffSession(supabase)).resolves.toEqual({ kind: "mfa_required" });
  expect(rpc).not.toHaveBeenCalled();
});

it("treats missing or refused staff rows as no access", async () => {
  const missing = fakeClient({
    user: { id: USER, email: "nobody@ybuy.test" },
    aal: { currentLevel: "aal2" },
  });
  await expect(readStaffSession(missing.supabase)).resolves.toMatchObject({ kind: "no_access" });

  const refused = fakeClient({
    user: { id: USER, email: "admin@ybuy.test" },
    aal: { currentLevel: "aal2" },
    data: { ok: false, code: "forbidden" },
  });
  await expect(readStaffSession(refused.supabase)).resolves.toMatchObject({ kind: "no_access" });
});

it("records staff sign-in through the audited RPC", async () => {
  const { supabase, rpc } = fakeClient({ data: { ok: true } });
  await recordStaffSignIn(supabase);
  expect(rpc).toHaveBeenCalledWith("staff_record_sign_in", {});
});

it("sends a Super Admin magic link to the correct portal", async () => {
  const signInWithOtp = vi.fn(async (_options: {
    email: string;
    options: { shouldCreateUser: boolean; emailRedirectTo: string; captchaToken: string };
  }) => ({ error: null }));
  const supabase = { auth: { signInWithOtp } } as unknown as SupabaseClient;
  await sendStaffEmailCode(supabase, "staff@example.test", "/control/config", "control", "captcha-token");
  const options = signInWithOtp.mock.calls[0]?.[0];
  if (!options) throw new Error("Expected an email sign-in request");
  const redirect = new URL(options.options.emailRedirectTo);
  expect(redirect.pathname).toBe("/control/sign-in");
  expect(redirect.searchParams.get("flow")).toBe("staff");
  expect(redirect.searchParams.get("next")).toBe("/control/config");
  expect(options.options.shouldCreateUser).toBe(false);
  expect(options.options.captchaToken).toBe("captcha-token");
});

it("refuses a staff email request without a CAPTCHA token", async () => {
  const signInWithOtp = vi.fn();
  const supabase = { auth: { signInWithOtp } } as unknown as SupabaseClient;
  await expect(sendStaffEmailCode(supabase, "staff@example.test", null, "admin", "")).rejects.toThrow("security check");
  expect(signInWithOtp).not.toHaveBeenCalled();
});

it.each(["admin", "control"] as const)("returns Google sign-in to the %s portal for MFA", async (portal) => {
  const signInWithOAuth = vi.fn(async (_options: {
    provider: string;
    options: { redirectTo: string };
  }) => ({ error: null }));
  const supabase = { auth: { signInWithOAuth } } as unknown as SupabaseClient;
  await signInStaffWithGoogle(supabase, portal, `/${portal}/bookings`);
  const options = signInWithOAuth.mock.calls[0]?.[0];
  if (!options) throw new Error("Expected a Google sign-in request");
  expect(options.provider).toBe("google");
  const redirect = new URL(options.options.redirectTo);
  expect(redirect.pathname).toBe(`/${portal}/sign-in`);
  expect(redirect.searchParams.get("flow")).toBe("staff");
  expect(redirect.searchParams.get("next")).toBe(`/${portal}/bookings`);
});

it("surfaces Google sign-in errors", async () => {
  const supabase = {
    auth: { signInWithOAuth: async () => ({ error: new Error("Google unavailable") }) },
  } as unknown as SupabaseClient;
  await expect(signInStaffWithGoogle(supabase, "control", "/control")).rejects.toThrow("Google unavailable");
});
