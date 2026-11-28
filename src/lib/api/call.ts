/** Error from our own JSON API: `message` is already user-safe (see HandoffError copy). */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/** Browser fetch for our `/api/*` routes with JSON in and out. Throws ApiError on non-2xx. */
export async function apiCall<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
  if (!res.ok) {
    throw new ApiError(data?.message ?? "That didn't go through. Try again.", data?.error ?? "failed", res.status);
  }
  return data as T;
}

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't go through. Try again.");
