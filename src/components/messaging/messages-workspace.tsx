"use client";

import { ChevronLeft, MessageCircle, Search } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { avatarUrl } from "@/lib/api/profile";
import type { InboxItem, Thread } from "@/lib/messaging/schema";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { CountBadge } from "@/components/ui/count-badge";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { MessageThread } from "./message-thread";
import { useMessagePresence } from "./use-presence";

export function MessagesWorkspace({ threads, selected, mobileSelected, userId }: {
  threads: InboxItem[];
  selected: string | null;
  mobileSelected: boolean;
  userId: string;
}) {
  const [query, setQuery] = useState("");
  const [blockedThreads, setBlockedThreads] = useState<string[]>([]);
  const [desktop, setDesktop] = useState(false);
  const [openThread, setOpenThread] = useState<Pick<Thread, "threadId" | "otherUserId" | "blocked"> | null>(null);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const onThreadLoaded = useCallback((thread: Pick<Thread, "threadId" | "otherUserId" | "blocked">) => {
    setOpenThread((current) => current?.threadId === thread.threadId && current.blocked === thread.blocked
      ? current : { threadId: thread.threadId, otherUserId: thread.otherUserId, blocked: thread.blocked });
  }, []);
  const participants = useMemo(() => {
    const list = threads.map((item) => ({
      threadId: item.threadId,
      otherUserId: item.otherUserId,
      blocked: item.blocked || blockedThreads.includes(item.threadId),
    }));
    if (openThread && !list.some((item) => item.threadId === openThread.threadId)) {
      list.push({ ...openThread, blocked: openThread.blocked || blockedThreads.includes(openThread.threadId) });
    }
    return list;
  }, [threads, openThread, blockedThreads]);
  const presence = useMessagePresence(participants, userId);
  const filtered = threads.filter((item) => `${item.otherName ?? ""} ${item.listingTitle} ${item.lastBody ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const selectedStatus = openThread ? presence.statuses[openThread.threadId] : undefined;

  return (
    <div data-message-conversation={mobileSelected ? "true" : undefined} className="mx-auto flex h-messages min-h-128 w-full max-w-page flex-col md:px-4 md:py-6">
      <h1 className="mb-4 hidden text-headline-md md:block">Messages</h1>
      {presence.unavailable ? <Banner tone="info" title="Live status unavailable. Messages still work." /> : null}
      <div className="flex min-h-0 flex-1 overflow-hidden bg-card md:rounded-xl md:border md:border-border">
        <aside aria-label="Conversations" className={`${mobileSelected ? "hidden md:flex" : "flex"} min-w-0 flex-1 flex-col md:max-w-96 md:border-r md:border-border`}>
          <div className="space-y-3 border-b border-border p-4">
            <h2 className="text-title-lg">Chats</h2>
            <div className="flex min-h-11 items-center gap-2 rounded-lg border border-input px-3">
              <Search aria-hidden="true" className="size-5 text-muted-foreground" />
              <input aria-label="Search messages" placeholder="Search messages" type="search" value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-body-md outline-none" />
            </div>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {filtered.map((item) => (
              <li key={item.bookingId}>
                <Link href={`/messages?booking=${item.bookingId}`} aria-current={item.bookingId === selected ? "page" : undefined}
                  className={`flex min-h-11 items-start gap-3 border-b border-border p-4 hover:bg-surface-low ${item.bookingId === selected ? "bg-selected" : ""}`}>
                  <span className="relative shrink-0">
                    <Avatar name={item.otherName ?? item.otherRole} src={avatarUrl(item.otherAvatarPath)} decorative />
                    {presence.statuses[item.threadId]?.online && !item.blocked ? <span aria-label="Active now" className="absolute right-0 bottom-0 size-3 rounded-full border-2 border-card bg-success" /> : null}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex justify-between gap-2 text-label-lg"><span className="truncate">{item.otherName ?? item.otherRole}</span><span className="shrink-0 text-body-sm text-muted-foreground">{item.lastAt ? new Date(item.lastAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : ""}</span></span>
                    <span className="truncate text-body-md text-muted-foreground">{item.lastMine ? "You: " : ""}{item.lastBody}</span>
                    <span className="flex items-center gap-2 text-body-sm text-muted-foreground"><span className="relative size-5 shrink-0 overflow-hidden rounded"><ImageWithFallback src={item.listingPhotoPath} alt="" fill sizes="20px" className="object-cover" /></span><span className="truncate">{item.listingTitle}</span></span>
                  </span>
                  {item.unread > 0 ? <CountBadge count={item.unread} /> : null}
                </Link>
              </li>
            ))}
          </ul>
          {filtered.length === 0 ? <p className="p-4 text-body-md text-muted-foreground">{threads.length ? "No conversations match." : "No messages yet. Message the owner or renter from a paid booking."}</p> : null}
        </aside>
        <div className={`${mobileSelected ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col`}>
          {selected && (mobileSelected || desktop) ? <>
            <Link href="/messages" className="flex min-h-11 items-center gap-1 px-3 text-label-lg text-primary md:hidden"><ChevronLeft aria-hidden="true" className="size-5" />Chats</Link>
            <MessageThread key={selected} bookingId={selected} userId={userId} online={selectedStatus?.online ?? false} typing={selectedStatus?.typing ?? false} onTyping={presence.setTyping} onBlocked={(id) => setBlockedThreads((current) => [...current, id])} onThreadLoaded={onThreadLoaded} />
          </> : <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-8 text-center text-muted-foreground"><MessageCircle aria-hidden="true" className="size-10" /><p className="text-title-md text-foreground">Pick a chat</p><p>Messages with owners and renters show here. Each chat is tied to a booking.</p></div>}
        </div>
      </div>
    </div>
  );
}
