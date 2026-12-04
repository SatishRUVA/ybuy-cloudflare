"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { queryKeys } from "@/lib/queries/keys";
import { useViewer } from "@/lib/queries/use-viewer";
import { PROMPTED_COOKIE, ONE_YEAR_SECONDS, parsePlaces, placeName, toPlace, type Place, type PlaceSource } from "./places";

export type ApplyResult = { ok: true; place: Place } | { ok: false; reason: "unknown_zip" | "failed" };

type LocationState = {
  /** The current search area: saved, or the automatic guess (IP or default market). */
  place: Place | null;
  /** true once the person saved a place (cookie or profile); false for the guesses. */
  saved: boolean;
  /** "ip" or "default" while the place is still a guess. */
  guess: "ip" | "default" | null;
  recent: Place[];
  /** The first GET /api/location has answered. */
  ready: boolean;
  apply: (place: Place, source: PlaceSource) => Promise<ApplyResult>;
  /** Reduce a browser fix to its ZIP (on the server) and keep it as a recent place. */
  recordGps: (lat: number, lng: number) => void;
  clearRecent: () => Promise<void>;
  /** The header location chip: focus returns here when the location popup closes. */
  chipRef: RefObject<HTMLButtonElement | null>;
};

const LocationContext = createContext<LocationState | null>(null);

export function useLocation(): LocationState {
  const ctx = useContext(LocationContext);
  if (!ctx) throw new Error("useLocation must be used inside <LocationProvider>");
  return ctx;
}

export function hasPromptedCookie(): boolean {
  return document.cookie.split("; ").some((c) => c === `${PROMPTED_COOKIE}=1`);
}

export function setPromptedCookie() {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${PROMPTED_COOKIE}=1; Max-Age=${ONE_YEAR_SECONDS}; Path=/; SameSite=Lax${secure}`;
}

/** Search area, recent places and the "Showing rentals near …" announcement, for every site page. */
export function LocationProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const viewer = useViewer();
  // A failed session lookup counts as signed out, like the header.
  const status = viewer.isFetched ? (viewer.data?.status ?? "signed-out") : undefined;
  const [place, setPlace] = useState<Place | null>(null);
  const [saved, setSaved] = useState(false);
  const [guess, setGuess] = useState<"ip" | "default" | null>(null);
  const [recent, setRecent] = useState<Place[]>([]);
  const [ready, setReady] = useState(false);
  const [announce, setAnnounce] = useState("");
  const chipRef = useRef<HTMLButtonElement | null>(null);

  // Load once the session is known, and again when it changes (sign-in merges the recent places).
  useEffect(() => {
    if (!status) return;
    const controller = new AbortController();
    fetch("/api/location", { signal: controller.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { place?: unknown; source?: string; saved?: boolean; recent?: unknown } | null) => {
        if (!body) return;
        setPlace(toPlace(body.place));
        setSaved(body.saved === true);
        setGuess(body.source === "ip" || body.source === "default" ? body.source : null);
        setRecent(parsePlaces(body.recent));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) setReady(true);
      });
    return () => controller.abort();
  }, [status]);

  const apply = useCallback(
    async (next: Place, source: PlaceSource): Promise<ApplyResult> => {
      let res: Response;
      try {
        res = await fetch("/api/location", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ zip: next.zip, city: next.city, source }),
        });
      } catch {
        return { ok: false, reason: "failed" };
      }
      if (res.status === 404) return { ok: false, reason: "unknown_zip" };
      if (!res.ok) return { ok: false, reason: "failed" };
      const body = (await res.json()) as { place: unknown; recent: unknown };
      const applied = toPlace(body.place) ?? next;
      setPlace(applied);
      setSaved(true);
      setGuess(null);
      setRecent(parsePlaces(body.recent));
      setAnnounce(`Showing rentals near ${placeName(applied)}`);
      if (status === "signed-in") void queryClient.invalidateQueries({ queryKey: queryKeys.myProfile });
      return { ok: true, place: applied };
    },
    [queryClient, status],
  );

  const recordGps = useCallback((lat: number, lng: number) => {
    void fetch("/api/location", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lat, lng, source: "gps" }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { recent?: unknown } | null) => {
        if (body) setRecent(parsePlaces(body.recent));
      })
      .catch(() => undefined);
  }, []);

  const clearRecent = useCallback(async () => {
    const res = await fetch("/api/location", { method: "DELETE" });
    if (!res.ok) throw new Error("clear failed");
    setRecent([]);
  }, []);

  const value = useMemo(
    () => ({ place, saved, guess, recent, ready, apply, recordGps, clearRecent, chipRef }),
    [place, saved, guess, recent, ready, apply, recordGps, clearRecent],
  );

  return (
    <LocationContext.Provider value={value}>
      {children}
      <div role="status" aria-live="polite" className="sr-only" data-testid="location-announcer">
        {announce}
      </div>
    </LocationContext.Provider>
  );
}
