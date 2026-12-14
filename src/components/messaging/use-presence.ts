"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

type Participant = { threadId: string; otherUserId: string; blocked: boolean };
type Status = { online: boolean; typing: boolean };

export function useMessagePresence(participants: Participant[], userId: string) {
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [unavailable, setUnavailable] = useState(false);
  const channels = useRef(new Map<string, RealtimeChannel>());
  const typing = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    let active = true;
    let cleanup = () => {};
    void loadSupabaseBrowserClient().then((supabase) => {
      if (!supabase || !active) {
        if (active) setUnavailable(true);
        return;
      }
      const current = new Map<string, RealtimeChannel>();
      for (const person of participants) {
        if (person.blocked) continue;
        const channel = supabase.channel(`thread:${person.threadId}`, {
          config: { private: true, presence: { key: userId } },
        });
        current.set(person.threadId, channel);
        channel.on("presence", { event: "sync" }, () => {
          const other = channel.presenceState<{ typing?: boolean }>()[person.otherUserId] ?? [];
          setStatuses((state) => ({
            ...state,
            [person.threadId]: { online: other.length > 0, typing: other.some((entry) => entry.typing === true) },
          }));
        }).subscribe((status) => {
          if (status === "SUBSCRIBED") {
            void channel.track({ typing: false }).then((result) => {
              if (active && result !== "ok") setUnavailable(true);
            });
          } else if (active && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) {
            setUnavailable(true);
          }
        });
      }
      channels.current = current;
      cleanup = () => {
        for (const timer of timers.current.values()) clearTimeout(timer);
        timers.current.clear();
        typing.current.clear();
        channels.current = new Map();
        for (const channel of current.values()) void supabase.removeChannel(channel);
      };
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; cleanup(); };
  }, [participants, userId]);

  const setTyping = useCallback((threadId: string, value: boolean) => {
    const channel = channels.current.get(threadId);
    if (!channel) return;
    const oldTimer = timers.current.get(threadId);
    if (oldTimer) clearTimeout(oldTimer);
    if (typing.current.has(threadId) !== value) {
      if (value) typing.current.add(threadId); else typing.current.delete(threadId);
      void channel.track({ typing: value }).then((result) => {
        if (result !== "ok") setUnavailable(true);
      });
    }
    if (value) timers.current.set(threadId, setTimeout(() => {
      typing.current.delete(threadId);
      void channel.track({ typing: false }).then((result) => {
        if (result !== "ok") setUnavailable(true);
      });
    }, 2500));
  }, []);

  return { statuses, unavailable, setTyping };
}
