import { z } from "zod";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

/** my_support_thread(): one of the caller's requests with the messages meant for them. */
export const SupportThreadSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable(),
  topic: z.string(),
  kind: z.string(),
  status: z.enum(["open", "waiting", "closed", "resolved"]),
  replyBy: z.string().nullable(),
  createdAt: z.string(),
  bookingId: z.uuid().nullable(),
  bookingCode: z.string().nullable(),
  canReply: z.boolean(),
  canAppeal: z.boolean(),
  appealUntil: z.string().nullable(),
  canRate: z.boolean(),
  hasRated: z.boolean(),
  messages: z.array(z.object({
    id: z.string(),
    at: z.string(),
    from: z.enum(["customer", "staff"]),
    author: z.string(),
    body: z.string(),
  })),
});
export type SupportThread = z.infer<typeof SupportThreadSchema>;

export async function loadSupportThread(db: Db, id: string): Promise<SupportThread | null> {
  const { data, error } = await db.rpc("my_support_thread", { p_ticket: id });
  if (error) throw new Error(`Support thread unavailable: ${error.message}`);
  const parsed = SupportThreadSchema.nullable().safeParse(data);
  if (!parsed.success) throw new Error("Support thread has an unexpected shape");
  return parsed.data;
}
