"use client";

import { useCallback, useEffect, useState } from "react";
import { callStaffRpc, StaffRpcError } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

/** Loads one staff RPC with the shared refusal contract and a manual refresh. */
export function useStaffData<T>(rpc: string, args: Record<string, unknown> = {}) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(args);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const client = getSupabaseBrowserClient();
      if (!client) throw new StaffRpcError("rpc_error", rpc);
      setData(await callStaffRpc<T>(client, rpc, JSON.parse(key) as Record<string, unknown>));
    } catch (cause) {
      setData(null);
      setError(cause instanceof Error ? cause.message : "Could not load records.");
    } finally {
      setLoading(false);
    }
  }, [rpc, key]);

  useEffect(() => {
    void load();
  }, [load]);

  return { data, loading, error, refresh: load };
}
