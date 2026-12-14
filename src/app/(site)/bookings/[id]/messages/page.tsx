import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { MessagesWorkspace } from "@/components/messaging/messages-workspace";
import { signInUrl } from "@/lib/auth/redirect";
import { listThreads } from "@/lib/messaging/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Messages", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function BookingMessagesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl(`/bookings/${id}/messages`));
  const threads = await listThreads(db);
  return <MessagesWorkspace threads={threads} selected={id} mobileSelected userId={user.id} />;
}
