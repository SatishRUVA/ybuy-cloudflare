"use client";

import { useState } from "react";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

/** Calls one staff RPC with the shared refusal contract and exposes pending/error state. */
export function useStaffAction<T = unknown>(rpc: string) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(args: Record<string, unknown> = {}): Promise<T | null> {
    setPending(true);
    setError(null);
    try {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("Staff services are unavailable.");
      return await callStaffRpc<T>(client, rpc, args);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action could not be completed.");
      return null;
    } finally {
      setPending(false);
    }
  }

  return { run, pending, error, clearError: () => setError(null) };
}
