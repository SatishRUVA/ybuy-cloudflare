import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isSupabaseConfigured, publicEnv } from "@/lib/env";

/**
 * Cookie-less anon client for public reads (search). No session lookup, no cookies, so responses
 * stay cacheable and cheap on Workers. RLS limits it to published data.
 */
export function getSupabaseAnonClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  return createClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL as string,
    publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );
}
