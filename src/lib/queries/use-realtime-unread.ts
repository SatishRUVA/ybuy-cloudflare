"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { queryKeys } from "./keys";

/**
 * Refreshes the header counts when a message or notification row arrives. Realtime runs under
 * RLS, so only the viewer's own threads and notifications are delivered.
 */
export function useRealtimeUnread(userId: string | null) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    void loadSupabaseBrowserClient().then((supabase) => {
      if (!supabase || cancelled) return;
      const refresh = () => void qc.invalidateQueries({ queryKey: queryKeys.viewer });
      const channel = supabase
        .channel(`unread:${userId}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, refresh)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
          refresh,
        )
        .subscribe();
      cleanup = () => void supabase.removeChannel(channel);
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [userId, qc]);
}
