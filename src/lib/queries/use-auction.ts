"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  fetchAuctionState,
  fetchLiveAuctions,
  postAuctionPay,
  postAuctionQuote,
  postBid,
} from "@/lib/api/auctions";
import type { AuctionState, PayAuctionRequest } from "@/lib/auctions/schema";
import { betterClockSample, type ClockSample } from "@/lib/auctions/view";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { queryKeys } from "./keys";

/** Fallback polling while Realtime is not connected (live auctions need fresher data). */
const POLL_LIVE_MS = 5_000;
const POLL_IDLE_MS = 30_000;
/** Homepage/search cards poll lightly instead of holding a Realtime connection each. */
const CARDS_POLL_MS = 30_000;

/** Ticks every `ms` and returns the device time (combine with a clock offset for server time). */
export function useNow(ms = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * Live auction state. Realtime (postgres_changes on this auction's row, which every bid,
 * extension and close touches) triggers a refetch; the server state is always the source of
 * truth. While Realtime is down the query polls; on (re)subscribe it refetches immediately.
 * The clock offset comes from the fastest round trip so far.
 */
export function useAuctionState(auctionId: string, initial: AuctionState) {
  const clockRef = useRef<ClockSample | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [realtime, setRealtime] = useState(false);

  const query = useQuery({
    queryKey: queryKeys.auction(auctionId),
    queryFn: async ({ signal }) => {
      const { state, clock } = await fetchAuctionState(auctionId, signal);
      clockRef.current = betterClockSample(clockRef.current, clock);
      setOffsetMs(clockRef.current.offsetMs);
      return state;
    },
    initialData: initial,
    // Refetch on mount to measure the clock offset with a real round trip.
    initialDataUpdatedAt: 0,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (q) => {
      if (realtime) return false;
      const phase = q.state.data?.phase;
      return phase === "live" || phase === "ended" || phase === "offered" ? POLL_LIVE_MS : POLL_IDLE_MS;
    },
  });

  const { refetch } = query;
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    void loadSupabaseBrowserClient().then((sb) => {
      if (!sb || cancelled) return;
      const channel = sb
        .channel(`auction:${auctionId}`)
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "auctions", filter: `id=eq.${auctionId}` },
          () => void refetch(),
        )
        .subscribe((status) => {
          const up = status === "SUBSCRIBED";
          setRealtime(up);
          // A (re)connect may have missed changes: refetch the state.
          if (up) void refetch();
        });
      cleanup = () => void sb.removeChannel(channel);
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [auctionId, refetch]);

  return { query, offsetMs, realtime };
}

export function usePlaceBid(auctionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (amountCents: number) => postBid(auctionId, amountCents),
    onSuccess: (state) => qc.setQueryData(queryKeys.auction(auctionId), state),
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.auction(auctionId) }),
  });
}

export function useAuctionQuote(auctionId: string, req: PayAuctionRequest, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.auctionQuote(auctionId, req),
    queryFn: () => postAuctionQuote(auctionId, req),
    enabled,
    staleTime: 15_000,
    placeholderData: (prev) => prev,
    retry: false,
  });
}

export function usePayAuction(auctionId: string) {
  return useMutation({ mutationFn: (req: PayAuctionRequest) => postAuctionPay(auctionId, req) });
}

/** Current bid and end time for the bidding cards in view, polled lightly while visible. */
export function useLiveAuctions(listingIds: string[]) {
  const key = [...new Set(listingIds)].sort().join(",");
  return useQuery({
    queryKey: queryKeys.liveAuctions(key),
    queryFn: ({ signal }) => fetchLiveAuctions(key.split(","), signal),
    enabled: key.length > 0,
    refetchInterval: CARDS_POLL_MS,
    staleTime: 10_000,
  });
}

/** Live auction per listing id for a list of cards (only bidding listings are asked for). */
export function useLiveAuctionMap(listings: { id: string; biddingEnabled: boolean }[] | undefined) {
  const ids = (listings ?? []).filter((l) => l.biddingEnabled).map((l) => l.id);
  const live = useLiveAuctions(ids);
  const byListing = new Map((live.data?.auctions ?? []).map((a) => [a.listingId, a]));
  return { byListing, offsetMs: live.data?.clock.offsetMs ?? 0 };
}
