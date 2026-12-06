"use client";

import { MapPin } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { loadDetails, loadSuggestions } from "@/lib/places/client";
import type { PlaceDetails, PlaceKind, PlaceSuggestion } from "@/lib/places/types";
import { useAppConfig } from "@/lib/queries/use-app-config";
import { cn } from "@/lib/utils/cn";

type AddressAutocompleteProps = Omit<
  ComponentProps<typeof Input>,
  "value" | "onChange" | "onSelect" | "role" | "type"
> & {
  /** address: street addresses · city: cities and ZIPs · place: cities, ZIPs and neighborhoods. */
  kind: PlaceKind;
  value: string;
  /** Typed text. Typing by hand always works, with or without suggestions. */
  onValueChange: (text: string) => void;
  /** The user picked a suggestion; details come from the server. */
  onSelect: (place: PlaceDetails) => void;
  /** Adds an advisory delivery-radius check to the details (renter delivery address). */
  listingId?: string;
};

/**
 * The one component for entering an address or place. Suggestions come from our own server routes
 * (Google Places API New); one session token per typing session, ended by the selection. If
 * suggestions are unavailable the field is a plain input and the server still validates the value.
 * Combobox ARIA: arrow keys, Enter, Escape, polite live-region announcements. "Powered by Google"
 * is shown with the suggestions.
 */
export function AddressAutocomplete({
  kind,
  value,
  onValueChange,
  onSelect,
  listingId,
  className,
  onKeyDown,
  onBlur,
  onFocus,
  ...rest
}: AddressAutocompleteProps) {
  const { data: config } = useAppConfig();
  const minChars = config?.places.minChars;
  const debounceMs = config?.places.debounceMs;
  const listId = useId();
  const [items, setItems] = useState<PlaceSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [announce, setAnnounce] = useState("");
  const token = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abort = useRef<AbortController | null>(null);
  const off = useRef(false);
  const focused = useRef(false);
  const selection = useRef(0);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      abort.current?.abort();
    },
    [],
  );

  function search(text: string) {
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
    const query = text.trim();
    if (off.current || minChars == null || debounceMs == null || query.length < minChars) {
      setItems([]);
      setOpen(false);
      setAnnounce("");
      return;
    }
    timer.current = setTimeout(async () => {
      token.current ??= crypto.randomUUID();
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      const result = await loadSuggestions({ input: query, sessionToken: token.current, kind }, controller.signal);
      // A late answer must not open the list after the user moved on.
      if (controller.signal.aborted || !focused.current) return;
      setBusy(false);
      if (!result.ok) {
        // Not configured: stop asking. Any other failure: no suggestions this time.
        if (result.reason === "unavailable") off.current = true;
        setItems([]);
        setOpen(false);
        setAnnounce("");
        return;
      }
      setItems(result.suggestions);
      setActive(-1);
      setOpen(result.suggestions.length > 0);
      setAnnounce(
        result.suggestions.length > 0
          ? `${result.suggestions.length} suggestions available. Use the up and down arrow keys, then Enter.`
          : "No suggestions. You can keep typing your own.",
      );
    }, debounceMs);
  }

  async function choose(s: PlaceSuggestion) {
    const sessionToken = token.current ?? crypto.randomUUID();
    token.current = null;
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
    const requestId = ++selection.current;
    onValueChange(s.main);
    setOpen(false);
    setItems([]);
    setBusy(true);
    const place = await loadDetails({ placeId: s.placeId, sessionToken, kind, ...(listingId ? { listingId } : {}) });
    if (requestId !== selection.current) return;
    setBusy(false);
    if (place) {
      onSelect(place);
      setAnnounce("Address filled in. Check the details below.");
    } else {
      setAnnounce("We couldn't load that suggestion. You can keep typing your own.");
    }
  }

  return (
    <div className="relative w-full">
      <Input
        {...rest}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        aria-busy={busy || undefined}
        className={className}
        leadingIcon={<MapPin />}
        onChange={(e) => {
          selection.current += 1;
          setBusy(false);
          onValueChange(e.target.value);
          search(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && items.length > 0) {
            e.preventDefault();
            setOpen(true);
            setActive((i) => (i + 1) % items.length);
          } else if (e.key === "ArrowUp" && open) {
            e.preventDefault();
            setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
          } else if (e.key === "Enter" && open && active >= 0 && items[active]) {
            e.preventDefault();
            void choose(items[active]);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          } else {
            onKeyDown?.(e);
          }
        }}
        onFocus={(e) => {
          focused.current = true;
          onFocus?.(e);
        }}
        onBlur={(e) => {
          focused.current = false;
          if (timer.current) clearTimeout(timer.current);
          abort.current?.abort();
          setBusy(false);
          onBlur?.(e);
          // Options use pointerdown + preventDefault, so a click never blurs first.
          setOpen(false);
        }}
      />
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      {busy ? <p className="mt-1 text-body-sm text-muted-foreground">Looking up address...</p> : null}
      {open ? (
        <div className="absolute inset-x-0 top-full z-60 mt-1.5 overflow-hidden rounded-md border border-border bg-card shadow-raised">
          <ul id={listId} role="listbox" aria-label="Suggestions" className="max-h-72 overflow-y-auto p-1">
            {items.map((s, i) => (
              <li
                key={s.placeId}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onPointerDown={(e) => {
                  e.preventDefault();
                  void choose(s);
                }}
                onPointerMove={() => setActive(i)}
                className={cn(
                  "flex min-h-11 cursor-pointer flex-col justify-center rounded-sm px-3 py-1.5",
                  i === active && "bg-surface-low",
                )}
              >
                <span className="text-body-lg text-foreground">{s.main}</span>
                {s.secondary ? <span className="text-body-md text-muted-foreground">{s.secondary}</span> : null}
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-3 py-1.5 text-right text-label-sm text-muted-foreground">
            Powered by Google
          </p>
        </div>
      ) : null}
    </div>
  );
}
