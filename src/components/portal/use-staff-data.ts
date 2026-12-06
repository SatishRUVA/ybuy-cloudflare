"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { callStaffRpc, StaffRpcError } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

/** Loads one staff RPC with the shared refusal contract and a manual refresh. */
export function useStaffData<T>(rpc: string, args: Record<string, unknown> = {}) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const key = JSON.stringify(args);
  const invalidate = useCallback(() => { request.current++; }, []);

  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const client = getSupabaseBrowserClient();
      if (!client) throw new StaffRpcError("rpc_error", rpc);
      const result = await callStaffRpc<T>(client, rpc, JSON.parse(key) as Record<string, unknown>);
      if (current === request.current) setData(result);
    } catch (cause) {
      if (current === request.current) {
        setData(null);
        setError(cause instanceof Error ? cause.message : "Could not load records.");
      }
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [rpc, key]);

  useEffect(() => {
    void load();
    return invalidate;
  }, [load, invalidate]);

  return { data, loading, error, refresh: load };
}
