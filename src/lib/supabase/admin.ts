import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getServiceRoleKey } from "@/lib/env.server";
import { publicEnv } from "@/lib/env";

/**
 * Service-role client. Bypasses RLS: use only for the narrow server tasks that need it
 * (currently: removing a duplicate account created by an unverified-email OAuth sign-in).
 * Returns null when the key isn't configured.
 */
export function getSupabaseAdminClient(): SupabaseClient | null {
  const key = getServiceRoleKey();
  const url = publicEnv.NEXT_PUBLIC_SUPABASE_URL;
  if (!key || !url) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
