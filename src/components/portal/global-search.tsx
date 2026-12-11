"use client";

import { CornerDownLeft, Loader2, Search, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils/cn";

export type StaffSearchResult = {
  kind: string;
  id: string;
  title: string;
  subtitle: string | null;
  reference: string | null;
  route: string;
  masked: boolean;
};

type Response = { ok?: boolean; code?: string; results?: StaffSearchResult[] };

const KIND_LABELS: Record<string, string> = {
  customer: "Customer",
  booking: "Booking",
  listing: "Listing",
  payment: "Payment",
  refund: "Refund",
  payout: "Payout",
  dispute: "Dispute",
  ticket: "Support",
};

/** Staff-only global search. Debounced RPC, keyboard navigation, masked results until Reveal. */
export function GlobalSearch({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const term = useDebouncedValue(query.trim(), 250);
  const [results, setResults] = useState<StaffSearchResult[]>([]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "refused">("idle");
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (term.length < 2) {
      setResults([]);
      setStatus("idle");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    void (async () => {
      try {
        const supabase = getSupabaseBrowserClient();
        if (!supabase) {
          if (!cancelled) setStatus("error");
          return;
        }
        const data = await callStaffRpc<Response>(supabase, "staff_search", { q: term });
        if (cancelled) return;
        if (data.ok === false) setStatus(data.code === "mfa_required" ? "refused" : "error");
        else {
          setResults(Array.isArray(data.results) ? data.results : []);
          setStatus("idle");
        }
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [term]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, []);

  const shown = open && term.length >= 2;

  function choose(result: StaffSearchResult) {
    setOpen(false);
    setQuery("");
    router.push(result.route);
  }

  return (
    <div ref={wrapper} className={cn("relative", compact ? "w-full" : "w-full max-w-xl")}>
      <div className="relative">
        <Search aria-hidden="true" className="absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((i) => Math.min(i + 1, results.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (event.key === "Enter" && results[active]) {
              event.preventDefault();
              choose(results[active]!);
            } else if (event.key === "Escape") {
              setOpen(false);
            }
          }}
          role="combobox"
          aria-expanded={shown}
          aria-controls="staff-search-results"
          aria-autocomplete="list"
          aria-label="Search people, bookings, payments and tickets"
          placeholder="Search people, bookings, payments…"
          className="min-h-12 w-full rounded-md border border-input bg-card pl-11 pr-4 text-body-lg text-foreground placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none"
        />
      </div>
      {shown ? (
        <div
          id="staff-search-results"
          role="listbox"
          aria-label="Search results"
          className="absolute z-40 mt-2 max-h-96 w-full overflow-y-auto rounded-lg border border-border bg-card shadow-raised"
        >
          {status === "loading" ? (
            <div className="flex items-center gap-2 px-4 py-6 text-body-md text-muted-foreground" role="status">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Searching…
            </div>
          ) : status === "refused" ? (
            <div className="flex items-center gap-2 px-4 py-6 text-body-md text-destructive-foreground" role="alert">
              <ShieldAlert aria-hidden="true" className="size-4" /> Re-authenticate to search.
            </div>
          ) : status === "error" ? (
            <div className="px-4 py-6 text-body-md text-destructive-foreground" role="alert">
              Search failed. Try again.
            </div>
          ) : results.length === 0 ? (
            <div className="px-4 py-6 text-body-md text-muted-foreground">No matches for “{term}”.</div>
          ) : (
            results.map((result, index) => (
              <button
                key={`${result.kind}-${result.id}`}
                type="button"
                role="option"
                aria-selected={index === active}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(result)}
                className={cn(
                  "flex w-full items-center justify-between gap-3 border-b border-border px-4 py-3 text-left last:border-0",
                  index === active && "bg-surface-low",
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate text-label-md text-foreground">
                    {result.reference ?? result.title}
                  </span>
                  <span className="block truncate text-body-sm text-muted-foreground">
                    {KIND_LABELS[result.kind] ?? result.kind} · {result.subtitle ?? "No details"}
                    {result.masked ? " · Hidden until Reveal" : ""}
                  </span>
                </span>
                <CornerDownLeft aria-hidden="true" className={cn("size-4 shrink-0", index === active ? "text-foreground" : "text-transparent")} />
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
