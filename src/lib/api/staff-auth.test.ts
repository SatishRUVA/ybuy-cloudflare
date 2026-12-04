import type { SupabaseClient } from "@supabase/supabase-js";
import { readStaffSession, recordStaffSignIn } from "./staff-auth";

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
