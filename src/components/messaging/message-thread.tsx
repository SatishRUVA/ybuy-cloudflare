"use client";

import Image from "next/image";
import Link from "next/link";
import { ImagePlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BlockButton } from "@/components/safety/block-button";
import { ReportButton } from "@/components/safety/report-button";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { avatarUrl } from "@/lib/api/profile";
import { ImagePrepError, prepareListingPhoto } from "@/lib/images/compress";
import { groupMessages } from "@/lib/messaging/group";
import { containsPhoneNumber } from "@/lib/messaging/redact";
import type { ChatMessage, Thread } from "@/lib/messaging/schema";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

const ROLE_LABEL = { renter: "Renter", owner: "Owner" } as const;
const QUICK_REPLIES = ["On my way", "Running 10 min late", "Here now", "Thanks!"];

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string; code?: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    return res.ok ? { ok: true, data: body as T } : { ok: false, message: body.message ?? "Something went wrong.", code: body.error };
  } catch {
    return { ok: false, message: "Check your connection and try again." };
  }
}

function ChatPhoto({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    void loadSupabaseBrowserClient().then(async (supabase) => {
      if (!supabase) throw new Error("Storage unavailable");
      const { data, error: downloadError } = await supabase.storage.from("message-photos").download(path);
      if (downloadError) throw downloadError;
      if (active) {
        objectUrl = URL.createObjectURL(data);
        setUrl(objectUrl);
      }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [path]);
  if (error) return <p role="alert">Photo unavailable. Reload to try again.</p>;
  if (!url) return <p role="status">Loading photo...</p>;
  return <Image src={url} alt="Photo sent in this conversation" width={320} height={240} unoptimized className="h-auto max-h-80 max-w-full rounded-lg object-contain" />;
}

export function MessageThread({ bookingId, userId, online, typing, onTyping, onBlocked, onThreadLoaded }: {
  bookingId: string;
  userId: string;
  online: boolean;
  typing: boolean;
  onTyping: (threadId: string, value: boolean) => void;
  onBlocked: (threadId: string) => void;
  onThreadLoaded: (thread: Pick<Thread, "threadId" | "otherUserId" | "blocked">) => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const result = await call<Thread>(`/api/bookings/${bookingId}/messages`);
    if (!result.ok) { setError(result.message); return; }
    setThread(result.data);
    setMessages(result.data.messages);
    onThreadLoaded(result.data);
  }, [bookingId, onThreadLoaded]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!thread?.threadId) return;
    let active = true;
    let cleanup = () => {};
    void loadSupabaseBrowserClient().then((supabase) => {
      if (!supabase || !active) return;
      const channel = supabase.channel(`message-events:${thread.threadId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `thread_id=eq.${thread.threadId}` }, () => void refresh())
        .subscribe();
      cleanup = () => { void supabase.removeChannel(channel); };
    });
    return () => { active = false; cleanup(); };
  }, [thread?.threadId, refresh]);

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [messages.length]);

  async function send(payload: { body: string } | { photoPath: string }) {
    if (sending || thread?.blocked) return;
    setSending(true);
    setError(null);
    const result = await call<ChatMessage>(`/api/bookings/${bookingId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSending(false);
    if (!result.ok) {
      if (result.code === "blocked_pair" && thread) {
        setThread({ ...thread, blocked: true });
        onBlocked(thread.threadId);
      }
      setError(result.message);
      return;
    }
    setMessages((current) => current.some((message) => message.id === result.data.id) ? current : [...current, result.data]);
    if ("body" in payload) setDraft("");
    if (thread) onTyping(thread.threadId, false);
  }

  async function attach(file: File | undefined) {
    if (!file || !thread || sending) return;
    setSending(true);
    setError(null);
    try {
      const blob = await prepareListingPhoto(
        file,
        { maxBytes: thread.photoMaxBytes, minEdgePx: 200, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] },
        1600,
      );
      const extension = blob.type === "image/jpeg" ? "jpg" : "webp";
      const supabase = await loadSupabaseBrowserClient();
      if (!supabase) throw new Error("Storage unavailable");
      const path = `${bookingId}/${userId}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await supabase.storage.from("message-photos").upload(path, blob, { contentType: blob.type, upsert: false });
      if (uploadError) throw uploadError;
      setSending(false);
      await send({ photoPath: path });
    } catch (error) {
      setSending(false);
      setError(
        error instanceof ImagePrepError
          ? {
              type: "Choose a JPG, PNG or WebP photo.",
              too_large: "That photo is too large. Choose a smaller photo.",
              too_small: "That photo is too small.",
              unreadable: "We couldn't read that photo. Try another one.",
            }[error.problem]
          : "The photo couldn't be uploaded. Check your connection and try again.",
      );
    }
  }

  if (!thread) return error ? <Banner tone="error" title="Messages unavailable" description={error} /> : <Skeleton className="h-64 w-full" />;
  const other = ROLE_LABEL[thread.otherRole];
  const groups = groupMessages(messages);
  return (
    <section aria-label={`Messages with the ${other.toLowerCase()}`} className="flex min-h-0 flex-1 flex-col gap-3" data-testid="thread">
      <header className="flex flex-wrap items-center gap-3 border-b border-border p-3">
        <Avatar name={thread.otherName ?? other} src={avatarUrl(thread.otherAvatarPath)} decorative />
        <div className="min-w-0 flex-1">
          <p className="text-title-md">{thread.otherName ?? other}</p>
          <p className="text-body-sm text-muted-foreground">{online ? "Active now" : other}</p>
        </div>
        <Link href={`/bookings/${bookingId}`} className="flex min-h-11 items-center gap-2 rounded-lg border border-border p-2 text-label-md">
          <span className="relative size-11 shrink-0 overflow-hidden rounded-md"><ImageWithFallback src={thread.listingPhotoPath} alt="" fill sizes="44px" className="object-cover" /></span>
          <span>{thread.listingTitle}<span className="block text-body-sm text-muted-foreground">{thread.startDate} – {thread.endDate}</span></span>
        </Link>
      </header>
      <details className="mx-3 rounded-lg border border-border bg-card px-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-label-lg">Safety options</summary>
        <p className="mb-2 text-body-md">Report an individual message below or block this person.</p>
        <BlockButton userId={thread.otherUserId} name={thread.otherName ?? other} onBlocked={() => { setThread({ ...thread, blocked: true, blockedByViewer: true }); onBlocked(thread.threadId); }} />
      </details>
      <div role="log" aria-live="polite" className="min-h-32 flex-1 space-y-3 overflow-y-auto p-3">
        <p className="text-center text-body-sm text-muted-foreground">Booking {thread.bookingStatus.replaceAll("_", " ")} · {thread.startDate} – {thread.endDate}</p>
        {groups.length === 0 ? <p className="text-body-md text-muted-foreground">No messages yet. Say hello.</p> : null}
        {groups.map((group, index) => {
          const first = group.messages[0]!;
          const last = group.messages[group.messages.length - 1]!;
          return (
            <div key={first.id}>
              {index === 0 || groups[index - 1]?.day !== group.day ? <p className="my-3 text-center text-body-sm text-muted-foreground">{new Date(first.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</p> : null}
              <div className={first.mine ? "flex flex-col items-end gap-1" : "flex flex-col items-start gap-1"}>
                <span className="text-label-md text-muted-foreground">{first.mine ? "You" : ROLE_LABEL[first.role]}</span>
                {group.messages.map((message) => (
                  <div key={message.id} data-testid="message" className={message.mine ? "max-w-prose rounded-lg bg-selected px-3 py-2 text-selected-foreground" : "max-w-prose rounded-lg bg-surface-low px-3 py-2 text-foreground"}>
                    <span className="sr-only">{message.mine ? "You" : ROLE_LABEL[message.role]}</span>
                    {message.photoPath ? <ChatPhoto path={message.photoPath} /> : <p>{message.body}</p>}
                    {message.redacted ? <p className="text-body-sm text-muted-foreground">A phone number was hidden.</p> : null}
                    {!message.mine ? <ReportButton targetType="message" targetId={String(message.id)} label="Report message" /> : null}
                  </div>
                ))}
                <span className="text-body-sm text-muted-foreground">{new Date(last.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}{last.mine ? ` · ${last.readAt ? "Seen" : "Delivered"}` : ""}</span>
              </div>
            </div>
          );
        })}
        {typing && !thread.blocked ? <p role="status" className="text-body-sm text-muted-foreground">{thread.otherName ?? other} is typing...</p> : null}
        <div ref={endRef} />
      </div>
      {error ? <div className="px-3"><Banner tone="error" title={error} /></div> : null}
      {thread.blocked ? (
        <div className="p-3"><Banner tone="info" title="You can't contact this person." description={thread.blockedByViewer
          ? <Link className="inline-flex min-h-11 items-center text-primary underline" href="/account?section=blocked">Unblock this person</Link>
          : "Messages are off. Contact Support if you need help with your booking."} /></div>
      ) : (
        <div className="space-y-2 border-t border-border p-3">
          <div className="flex flex-wrap gap-2">{QUICK_REPLIES.map((reply) => <Button key={reply} variant="secondary" disabled={sending} onClick={() => void send({ body: reply })}>{reply}</Button>)}</div>
          <form onSubmit={(event) => { event.preventDefault(); if (draft.trim()) void send({ body: draft }); }} className="flex items-end gap-2">
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Choose a photo" onChange={(event) => { void attach(event.target.files?.[0]); event.target.value = ""; }} />
            <Button type="button" variant="secondary" disabled={sending} aria-label="Send a photo" onClick={() => fileRef.current?.click()}><ImagePlus aria-hidden="true" /></Button>
            <label htmlFor="message-body" className="sr-only">Message the {other.toLowerCase()}</label>
            <Textarea id="message-body" rows={1} value={draft} onChange={(event) => { setDraft(event.target.value); onTyping(thread.threadId, Boolean(event.target.value.trim())); }} onBlur={() => onTyping(thread.threadId, false)} onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (draft.trim()) void send({ body: draft }); }
            }} maxLength={thread.messageMaxChars} className="field-sizing-content max-h-40 min-h-11 flex-1" />
            <Button type="submit" disabled={sending || !draft.trim()}>Send</Button>
          </form>
          {containsPhoneNumber(draft) ? <p className="text-body-sm text-muted-foreground">Phone numbers are hidden before sending.</p> : null}
          <p className="text-body-sm text-muted-foreground">Phone numbers are hidden. Keep payments on YBuy.</p>
        </div>
      )}
    </section>
  );
}
