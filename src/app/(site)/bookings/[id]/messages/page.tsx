import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { MessageThread } from "@/components/messaging/message-thread";
import { PageContainer } from "@/components/layout/page-container";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Messages", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function BookingMessagesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!user) redirect(signInUrl(`/bookings/${id}/messages`));
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <Link href={`/bookings/${id}`} className="inline-flex min-h-11 items-center gap-1 text-label-lg text-primary hover:underline">
        <ChevronLeft aria-hidden="true" className="size-5" />
        Booking
      </Link>
      <h1 className="text-headline-md text-foreground">Messages</h1>
      <MessageThread bookingId={id} userId={user.id} />
    </PageContainer>
  );
}
