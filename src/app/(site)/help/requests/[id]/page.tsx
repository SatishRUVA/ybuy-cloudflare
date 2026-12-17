import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { RequestReply } from "@/components/help/request-reply";
import { RequestDecisionActions } from "@/components/help/request-decision-actions";
import { PageContainer } from "@/components/layout/page-container";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import { signInUrl } from "@/lib/auth/redirect";
import { REQUEST_STATUS } from "@/lib/help/requests";
import { loadSupportThread } from "@/lib/help/thread";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils/cn";
import { CircleCheck, CircleDot, Clock } from "lucide-react";

export const metadata: Metadata = { title: "Your request", robots: { index: false } };
export const dynamic = "force-dynamic";

const ICON = { open: CircleDot, waiting: Clock, resolved: CircleCheck, closed: CircleCheck } as const;

/** One support request as a conversation: what you wrote, the team's replies and your answers. */
export default async function SupportRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl(`/help/requests/${id}`));
  const thread = await loadSupportThread(db, id);
  if (!thread) notFound();
  const st = REQUEST_STATUS[thread.status];

  return (
    <PageContainer className="py-8">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <Link href="/help" className="inline-flex min-h-11 items-center gap-1 self-start text-label-lg text-primary hover:underline">
        <ChevronLeft aria-hidden="true" className="size-5" /> Help
      </Link>
      <header className="flex flex-col gap-2">
        <h1 className="text-headline-md">{thread.topic}</h1>
        <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted-foreground">
          <StatusPill tone={st.tone} icon={ICON[thread.status]}>{st.label}</StatusPill>
          {thread.status === "waiting" && thread.replyBy ? (
            <span>· Reply by <LocalTime iso={thread.replyBy} /></span>
          ) : null}
          {thread.publicCode ? <span>{thread.publicCode}</span> : null}
          <span>· <LocalTime iso={thread.createdAt} variant="date" prefix="opened " /></span>
          {thread.bookingId ? (
            <Link href={`/bookings/${thread.bookingId}`} className="inline-flex min-h-11 items-center text-primary hover:underline">
              · Booking {thread.bookingCode ?? ""}
            </Link>
          ) : null}
        </div>
      </header>
      <ol className="flex flex-col gap-3" aria-label="Conversation" data-testid="request-thread">
        {thread.messages.map((m) => (
          <li key={m.id} className={cn("max-w-xl rounded-lg p-4", m.from === "customer" ? "self-end bg-selected" : "self-start border border-border bg-card")}>
            <p className="text-label-sm text-muted-foreground">{m.author} · <LocalTime iso={m.at} /></p>
            <p className="mt-1 whitespace-pre-wrap text-body-md text-foreground">{m.body}</p>
          </li>
        ))}
      </ol>
      {thread.status === "closed" ? (
        <p className="rounded-lg bg-surface-low p-4 text-body-md text-muted-foreground">
          This request is closed. Your reply will start a new request.
        </p>
      ) : null}
      {thread.canReply ? <RequestReply id={thread.id} closed={thread.status === "closed"} /> : null}
      <RequestDecisionActions
        id={thread.id}
        canAppeal={thread.canAppeal}
        canRate={thread.canRate}
        hasRated={thread.hasRated}
      />
      </div>
    </PageContainer>
  );
}
