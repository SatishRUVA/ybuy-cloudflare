import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Loads the Supabase browser client on demand, so supabase-js stays out of the first-load bundle
 * of pages that don't need it until after hydration (e.g. search results use /api/search).
 */
export async function loadSupabaseBrowserClient(): Promise<SupabaseClient | null> {
  const { getSupabaseBrowserClient } = await import("./browser");
  return getSupabaseBrowserClient();
}
