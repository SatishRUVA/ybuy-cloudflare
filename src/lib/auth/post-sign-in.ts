import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { onboardingUrl, safeNextPath, signInUrl } from "./redirect";

/** A user created this recently is treated as "just created by this sign-in". */
const NEW_USER_WINDOW_MS = 2 * 60 * 1000;

/**
 * Account-linking guard (docs/auth-setup.md#account-linking). Supabase links identities with the
 * same verified email automatically. If this sign-in created a *new* user whose email already
 * belongs to another account (provider email unverified), remove the duplicate and ask the person
 * to use their original sign-in method. Returns a redirect path, or null when there's no conflict.
 */
async function resolveDuplicateAccount(
  supabase: SupabaseClient,
  user: User,
): Promise<string | null> {
  const { data: conflict, error } = await supabase.rpc("account_email_conflict");
  if (error || conflict !== true) return null;

  await supabase.auth.signOut();
  await removeDuplicateIfSafe(user);
  return signInUrl("/", "account_exists");
}

/** True only for an account created by this very sign-in attempt. */
export function isCreatedInThisAttempt(createdAt: string, now = Date.now()): boolean {
  return now - new Date(createdAt).getTime() < NEW_USER_WINDOW_MS;
}

/**
 * Deletes the duplicate only if it was created in this sign-in attempt AND owns no related data
 * (listings, bookings, messages, bids, payouts). Any doubt (missing key, failed check) keeps it.
 */
export async function removeDuplicateIfSafe(
  user: Pick<User, "id" | "created_at">,
): Promise<boolean> {
  if (!isCreatedInThisAttempt(user.created_at)) return false;
  const admin = getSupabaseAdminClient();
  if (!admin) {
    console.error(
      "[auth] duplicate account not removed: SUPABASE_SERVICE_ROLE_KEY missing",
      user.id,
    );
    return false;
  }
  const { data: hasData, error } = await admin.rpc("account_has_related_data", { target: user.id });
  if (error || hasData !== false) {
    console.error("[auth] duplicate account kept: related-data check not clean", user.id);
    return false;
  }
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  return !deleteError;
}

/** Where to send someone after a successful sign-in or email confirmation. */
export async function postSignInRedirect(
  supabase: SupabaseClient,
  user: User,
  next: string | null,
): Promise<string> {
  const duplicate = await resolveDuplicateAccount(supabase, user);
  if (duplicate) return duplicate;

  const target = safeNextPath(next, "/activity");
  const { data: profile } = await supabase
    .from("profiles")
    .select("onboarding_completed_at")
    .eq("id", user.id)
    .maybeSingle();
  return profile?.onboarding_completed_at ? target : onboardingUrl(target);
}
