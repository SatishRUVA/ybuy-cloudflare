"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
// Types only: the server validates every quote, so the browser bundle doesn't need zod here.
import type { Quote, QuoteErrorBody, QuoteRequest } from "@/lib/quote/schema";
import { queryKeys } from "./keys";

/** A priced quote, or a business answer from the server (unavailable dates, sold out…). */
export type QuoteOutcome =
  { kind: "quote"; quote: Quote } | { kind: "rejected"; error: QuoteErrorBody };

export class QuoteRequestFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuoteRequestFailed";
  }
}

export async function fetchQuote(req: QuoteRequest, signal?: AbortSignal): Promise<QuoteOutcome> {
  const res = await fetch("/api/quote", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && body && Array.isArray(body.lines)) return { kind: "quote", quote: body as Quote };
  // 4xx answers are part of the flow (shown inline); 5xx are failures (retry state).
  if (res.status >= 400 && res.status < 500 && body && typeof body.error === "string") {
    return { kind: "rejected", error: body as QuoteErrorBody };
  }
  throw new QuoteRequestFailed(`Quote failed (${res.status})`);
}

/** Server estimate for the booking card. Disabled until the request is complete. */
export function useQuote(req: QuoteRequest | null) {
  return useQuery({
    queryKey: queryKeys.quote(req ?? {}),
    queryFn: ({ signal }) => fetchQuote(req as QuoteRequest, signal),
    enabled: req !== null,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: 1,
  });
}
