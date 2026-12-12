"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { BlockButton } from "@/components/safety/block-button";
import { ReportButton } from "@/components/safety/report-button";
import { containsPhoneNumber } from "@/lib/messaging/redact";
import type { ChatMessage, Thread } from "@/lib/messaging/schema";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

const ROLE_LABEL = { renter: "Renter", owner: "Owner" } as const;

type Row = { id: number; sender_id: string; body: string; redacted: boolean; created_at: string };

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string; code?: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    return res.ok ? { ok: true, data: body as T } : { ok: false, message: body.message ?? "Something went wrong.", code: body.error };
  } catch {
    return { ok: false, message: "Check your connection and try again." };
  }
}

/** One thread per booking. Role labels only; the server hides phone numbers. Live via Realtime under RLS. */
export function MessageThread({ bookingId, userId }: { bookingId: string; userId: string }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLLIElement>(null);
  const roleRef = useRef<Thread["viewerRole"]>("renter");

  useEffect(() => {
    void call<Thread>(`/api/bookings/${bookingId}/messages`).then((r) => {
      if (!r.ok) return setError(r.message);
      roleRef.current = r.data.viewerRole;
      setThread(r.data);
      setMessages(r.data.messages);
    });
  }, [bookingId]);

  const add = useCallback((m: ChatMessage) => setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m])), []);

  useEffect(() => {
    if (!thread) return;
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    void loadSupabaseBrowserClient().then((supabase) => {
      if (!supabase || cancelled) return;
      const channel = supabase
        .channel(`thread:${thread.threadId}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "messages", filter: `thread_id=eq.${thread.threadId}` },
          (payload) => {
            const row = payload.new as Row;
            const mine = row.sender_id === userId;
            const viewer = roleRef.current;
            add({
              id: row.id,
              body: row.body,
              redacted: row.redacted,
              createdAt: row.created_at,
              mine,
              role: mine ? viewer : viewer === "renter" ? "owner" : "renter",
              senderName: null,
            });
            if (!mine) void call(`/api/bookings/${bookingId}/messages`);
          },
        )
        .subscribe();
      cleanup = () => void supabase.removeChannel(channel);
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [thread, userId, bookingId, add]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || sending) return;
    setSending(true);
    setError(null);
    const r = await call<ChatMessage>(`/api/bookings/${bookingId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: draft }),
    });
    setSending(false);
    if (!r.ok) {
      if (r.code === "blocked_pair") setThread((current) => current ? { ...current, blocked: true } : current);
      return setError(r.message);
    }
    add(r.data);
    setDraft("");
  }

  if (!thread) {
    return error ? <Banner tone="error" title="Messages unavailable" description={error} /> : <Skeleton className="h-64 w-full" />;
  }
  const other = ROLE_LABEL[thread.otherRole];
  return (
    <section aria-label={`Messages with the ${other.toLowerCase()}`} className="flex flex-col gap-4" data-testid="thread">
      <p className="text-body-md text-muted-foreground">
        Messages stay on YBuy. Phone numbers are hidden. You are the {ROLE_LABEL[thread.viewerRole].toLowerCase()}.
      </p>
      <details className="rounded-lg border border-border bg-card p-4">
        <summary className="min-h-11 cursor-pointer text-label-lg">Safety options</summary>
        <p className="mb-2 text-body-md">Report an individual message below or block this person.</p>
        <BlockButton userId={thread.otherUserId} name={thread.otherName ?? other} onBlocked={() => setThread({ ...thread, blocked: true, blockedByViewer: true })} />
      </details>
      <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto rounded-lg border border-border bg-card p-4" aria-live="polite">
        {messages.length === 0 ? <li className="text-body-md text-muted-foreground">No messages yet. Say hello.</li> : null}
        {messages.map((m) => (
          <li key={m.id} className={m.mine ? "flex flex-col items-end gap-1" : "flex flex-col items-start gap-1"} data-testid="message">
            <span className="text-label-md text-muted-foreground">{m.mine ? "You" : ROLE_LABEL[m.role]}</span>
            <p className={m.mine ? "max-w-prose rounded-lg bg-selected px-3 py-2 text-selected-foreground" : "max-w-prose rounded-lg bg-surface-low px-3 py-2 text-foreground"}>
              {m.body}
            </p>
            {m.redacted ? <span className="text-body-sm text-muted-foreground">A phone number was hidden.</span> : null}
            {!m.mine ? (
              <ReportButton targetType="message" targetId={String(m.id)} label="Report message" />
            ) : null}
          </li>
        ))}
        <li ref={endRef} aria-hidden="true" />
      </ul>
      {error ? <Banner tone="error" title={error} /> : null}
      {thread.blocked ? (
        <Banner tone="info" title="You can't contact this person." description={
          thread.blockedByViewer
            ? <Link className="inline-flex min-h-11 items-center text-primary underline" href="/account#blocked">Unblock this person</Link>
            : "Messages are off. Contact Support if you need help with your booking."
        } />
      ) : <form onSubmit={(e) => void send(e)} className="flex flex-col gap-2">
        <label htmlFor="message-body" className="text-label-lg text-foreground">
          Message the {other.toLowerCase()}
        </label>
        <Textarea id="message-body" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={2000} />
        {containsPhoneNumber(draft) ? (
          <p className="text-body-sm text-muted-foreground">Phone numbers are hidden before sending.</p>
        ) : null}
        <Button type="submit" disabled={sending || !draft.trim()} className="self-end">
          Send
        </Button>
      </form>}
    </section>
  );
}
