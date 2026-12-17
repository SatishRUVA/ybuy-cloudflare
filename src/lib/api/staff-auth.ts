import type { SupabaseClient } from "@supabase/supabase-js";
import { safeNextPath } from "@/lib/auth/redirect";
import { callStaffRpc, StaffRpcError } from "@/lib/supabase/rpc";

export type StaffRole = "agent" | "admin" | "super_admin";

export type StaffSession = {
  userId: string;
  role: StaffRole;
  status: string;
  refundLimitCents: number | null;
  refundDailyLimitCents: number | null;
  email: string | null;
  /** Roles this account may switch itself to (owner testing); empty for normal staff. */
  switchRoles?: StaffRole[];
};

export type StaffSessionResult =
  | { kind: "ready"; session: StaffSession }
  | { kind: "signed_out" }
  | { kind: "mfa_required" }
  | { kind: "no_access"; message: string }
  | { kind: "error"; message: string };

type StaffMe = Omit<StaffSession, "email">;

function staffRedirectUrl(portal: "support" | "supervisor" | "admin" | "control", next: string | null | undefined): string {
  const redirectTo = new URL(`/${portal}/sign-in`, window.location.origin);
  redirectTo.searchParams.set("flow", "staff");
  const safe = safeNextPath(next, "");
  if (safe) redirectTo.searchParams.set("next", safe);
  return redirectTo.toString();
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : "The staff action could not be completed.";
}

/** Resolves the browser session, AAL and staff row. Never trusts a client-side role claim. */
export async function readStaffSession(supabase: SupabaseClient): Promise<StaffSessionResult> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError) return { kind: "error", message: userError.message };
  if (!user) return { kind: "signed_out" };

  const { data: aal, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError) return { kind: "error", message: aalError.message };
  // Google sign-ins skip YBuy's authenticator (owner decision); the database enforces the same rule.
  const google = aal?.currentAuthenticationMethods?.some((m) => typeof m !== "string" && m.method === "oauth") ?? false;
  if (aal?.currentLevel !== "aal2" && !google) return { kind: "mfa_required" };

  try {
    const me = await callStaffRpc<StaffMe | null>(supabase, "staff_me");
    if (!me || me.status !== "active") {
      return { kind: "no_access", message: "This account is not an active staff member." };
    }
    return { kind: "ready", session: { ...me, email: user.email ?? null } };
  } catch (err) {
    if (err instanceof StaffRpcError && err.code === "mfa_required") {
      return { kind: "mfa_required" };
    }
    if (err instanceof StaffRpcError && err.code === "forbidden") {
      return { kind: "no_access", message: err.message };
    }
    return { kind: "error", message: message(err) };
  }
}

/** Staff email codes never create an account: only seeded staff may sign in. */
export async function sendStaffEmailCode(
  supabase: SupabaseClient,
  email: string,
  next: string | null | undefined,
  portal: "support" | "supervisor" | "admin" | "control",
  captchaToken: string,
) {
  if (!captchaToken) throw new Error("Please complete the security check.");
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false, emailRedirectTo: staffRedirectUrl(portal, next), captchaToken },
  });
  if (error) throw error;
}

export async function signInStaffWithGoogle(
  supabase: SupabaseClient,
  portal: "support" | "supervisor" | "admin" | "control",
  next: string | null | undefined,
) {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: staffRedirectUrl(portal, next) },
  });
  if (error) throw error;
}

export async function verifyStaffEmailCode(
  supabase: SupabaseClient,
  email: string,
  code: string,
) {
  const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
  if (error) throw error;
  if (!data.user) throw new Error("The code could not be verified.");
  return data.user;
}

export type StaffMfaSetup = {
  factorId: string;
  enrolled: boolean;
  secret?: string;
  uri?: string;
};

/** Reuses a verified TOTP factor, or enrolls a new one and returns its secret once. */
export async function prepareStaffMfa(supabase: SupabaseClient): Promise<StaffMfaSetup> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw error;
  const totp = data?.totp ?? [];
  const verified = totp.find((factor) => factor.status === "verified");
  if (verified) return { factorId: verified.id, enrolled: true };

  for (const pending of totp) {
    const removed = await supabase.auth.mfa.unenroll({ factorId: pending.id });
    if (removed.error) throw removed.error;
  }
  const { data: enroll, error: enrollError } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    issuer: "YBuy",
    friendlyName: "YBuy staff",
  });
  if (enrollError || !enroll || enroll.type !== "totp") {
    throw enrollError ?? new Error("Authenticator setup could not be started.");
  }
  return {
    factorId: enroll.id,
    enrolled: false,
    secret: enroll.totp.secret,
    uri: enroll.totp.uri,
  };
}

export { verifyMfa as verifyStaffMfa } from "./mfa";

/** Switches an owner-testing account to another staff role (server checks switch_roles). */
export async function switchStaffRole(supabase: SupabaseClient, role: StaffRole) {
  await callStaffRpc(supabase, "staff_switch_role", { p_role: role });
}

/** Records the successful staff sign-in; history and rate limits are owned by the database. */
export async function recordStaffSignIn(supabase: SupabaseClient) {
  await callStaffRpc(supabase, "staff_record_sign_in");
}

export function staffErrorMessage(err: unknown): string {
  if (err instanceof StaffRpcError) return err.message;
  return message(err);
}
