import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";
import { MessagesWorkspace } from "@/components/messaging/messages-workspace";
import { signInUrl } from "@/lib/auth/redirect";
import { listThreads } from "@/lib/messaging/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Messages", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ booking?: string }> }) {
  const { booking } = await searchParams;
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/messages"));
  const threads = await listThreads(db);
  const requested = z.uuid().safeParse(booking);
  return <MessagesWorkspace threads={threads} selected={requested.success ? requested.data : threads[0]?.bookingId ?? null} mobileSelected={requested.success} userId={user.id} />;
}
