import { z } from "zod";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

export const SupportAboutYouSchema = z.object({
  enabled: z.boolean(),
  dateOfBirth: z.string().nullable(),
  aboutYou: z.enum(["woman", "man", "non_binary", "self_described", "prefer_not_to_say"]).nullable(),
});
export type SupportAboutYou = z.infer<typeof SupportAboutYouSchema>;

export async function loadSupportAboutYou(db: Db): Promise<SupportAboutYou> {
  const { data, error } = await db.rpc("my_support_about_you");
  if (error) throw new Error(`About you settings unavailable: ${error.message}`);
  const parsed = SupportAboutYouSchema.safeParse(data);
  if (!parsed.success) throw new Error("About you settings have an unexpected shape");
  return parsed.data;
}
