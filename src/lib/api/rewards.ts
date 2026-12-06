import { z } from "zod";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

const GrantSchema = z.strictObject({
  id: z.uuid(), points: z.number().int().nonnegative(), creditCents: z.number().int().nonnegative(),
});
const SignupRewardSchema = z.strictObject({
  userId: z.uuid(),
  status: z.enum(["unverified", "pending", "rewards_off", "granted", "already_granted", "already_claimed", "ineligible"]),
  grant: GrantSchema.nullable(),
  balancePoints: z.number().int().nonnegative(),
}).refine((value) => value.status !== "granted" || value.grant !== null, {
  message: "A granted signup reward requires its ledger entry.",
});

export type SignupRewardStatus = z.infer<typeof SignupRewardSchema>;
export type SignupGrant = z.infer<typeof GrantSchema>;

export async function getSignupRewardStatus(): Promise<SignupRewardStatus> {
  const db = await loadSupabaseBrowserClient();
  if (!db) throw new Error("Signup rewards are unavailable. Please sign in again.");
  const { data, error } = await db.rpc("my_signup_reward_status");
  if (error) throw error;
  return SignupRewardSchema.parse(data);
}
