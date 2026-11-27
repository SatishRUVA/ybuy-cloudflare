import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

async function client() {
  const supabase = await loadSupabaseBrowserClient();
  if (!supabase) throw new Error("Supabase is not configured");
  return supabase;
}

/** Ids of the signed-in user's saved listings (RLS: own rows only). */
export async function getSavedListingIds(): Promise<string[]> {
  const { data, error } = await (await client()).from("saved_listings").select("listing_id");
  if (error) throw error;
  return (data ?? []).map((r: { listing_id: string }) => r.listing_id);
}

export async function saveListing(userId: string, listingId: string): Promise<void> {
  const { error } = await (
    await client()
  )
    .from("saved_listings")
    .upsert(
      { user_id: userId, listing_id: listingId },
      { onConflict: "user_id,listing_id", ignoreDuplicates: true },
    );
  if (error) throw error;
}

export async function unsaveListing(userId: string, listingId: string): Promise<void> {
  const { error } = await (
    await client()
  )
    .from("saved_listings")
    .delete()
    .eq("user_id", userId)
    .eq("listing_id", listingId);
  if (error) throw error;
}
