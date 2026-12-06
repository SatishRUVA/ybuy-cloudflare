import type { Provider, User } from "@supabase/supabase-js";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { fromSupabaseError, type AuthErrorCode } from "@/lib/auth/errors";
import { safeNextPath } from "@/lib/auth/redirect";
import type { AuthProviderId } from "./schemas/config";

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    cause?: unknown,
  ) {
    super(code);
    this.name = "AuthError";
    this.cause = cause;
  }
}

async function client() {
  const supabase = await loadSupabaseBrowserClient();
  if (!supabase) throw new AuthError("auth_unavailable");
  return supabase;
}

function wrap(err: unknown): AuthError {
  return err instanceof AuthError ? err : new AuthError(fromSupabaseError(err), err);
}

function withNext(path: string, next: string | null | undefined, flow?: string): string {
  const url = new URL(path, window.location.origin);
  // Email templates append "&token_hash=…&type=…" to this URL, so it must already carry a query.
  if (flow) url.searchParams.set("flow", flow);
  const safe = safeNextPath(next, "");
  if (safe && safe !== "/") url.searchParams.set("next", safe);
  return url.toString();
}

/** Starts an OAuth (PKCE) round-trip. The browser leaves the page on success. */
export async function signInWithProvider(
  provider: Exclude<AuthProviderId, "email">,
  next?: string | null,
) {
  try {
    const { error } = await (
      await client()
    ).auth.signInWithOAuth({
      provider: provider as Provider,
      options: {
        redirectTo: withNext("/auth/callback", next),
        scopes: provider === "facebook" ? "email public_profile" : undefined,
      },
    });
    if (error) throw error;
  } catch (err) {
    throw wrap(err);
  }
}

/**
 * Passwordless email sign-in: one email containing a link and a 6-digit code (recommendation in
 * docs/auth-setup.md#why-passwordless). Creates the account on first use.
 */
export async function sendEmailSignIn(email: string, captchaToken: string, next?: string | null) {
  try {
    if (!captchaToken) throw new AuthError("captcha_required");
    const { error } = await (
      await client()
    ).auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        captchaToken,
        emailRedirectTo: withNext("/auth/confirm", next, "sign-in"),
      },
    });
    if (error) throw error;
  } catch (err) {
    throw wrap(err);
  }
}

/** Verifies the 6-digit code from the sign-in email (works on any device). */
export async function verifyEmailCode(email: string, code: string): Promise<User> {
  try {
    const { data, error } = await (
      await client()
    ).auth.verifyOtp({ email, token: code, type: "email" });
    if (error) throw error;
    if (!data.user) throw new AuthError("code_invalid");
    return data.user;
  } catch (err) {
    const wrapped = wrap(err);
    // A wrong or stale code is reported as "expired or invalid" by Supabase.
    throw wrapped.code === "link_expired" || wrapped.code === "unknown"
      ? new AuthError("code_invalid", err)
      : wrapped;
  }
}

export type AuthUserSummary = {
  email: string | null;
  emailConfirmed: boolean;
  pendingEmail: string | null;
  provider: string | null;
  phoneConfirmed: boolean;
};

export async function getAuthUser(): Promise<AuthUserSummary | null> {
  const { data } = await (await client()).auth.getUser();
  if (!data.user) return null;
  const u = data.user;
  return {
    email: u.email ?? null,
    emailConfirmed: Boolean(u.email_confirmed_at),
    phoneConfirmed: Boolean(u.phone && u.phone_confirmed_at),
    pendingEmail: u.new_email ?? null,
    provider: (u.app_metadata?.provider as string | undefined) ?? null,
  };
}

/** Adds/changes the account email; Supabase sends a confirmation link. */
export async function requestEmailVerification(email: string) {
  try {
    const { error } = await (
      await client()
    ).auth.updateUser(
      { email },
      { emailRedirectTo: withNext("/auth/confirm", "/onboarding", "email-change") },
    );
    if (error) throw error;
  } catch (err) {
    throw wrap(err);
  }
}

/** Ends the session. */
export async function signOut(): Promise<void> {
  const supabase = await loadSupabaseBrowserClient();
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) throw wrap(error);
}
