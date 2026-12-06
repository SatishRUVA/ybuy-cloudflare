import type { SupabaseClient } from "@supabase/supabase-js";

export async function verifyMfa(supabase: SupabaseClient, factorId: string, code: string) {
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) throw error;
}
