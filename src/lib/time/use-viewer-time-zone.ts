"use client";

import { useSyncExternalStore } from "react";
import { runtimeTimeZone } from "./format";

const subscribe = () => () => {};

/**
 * The browser's IANA zone, or null during the server render and hydration (the server's zone is
 * not the viewer's). React re-renders with the real zone right after hydration, so time text
 * rendered from it never causes a hydration mismatch.
 */
export function useViewerTimeZone(): string | null {
  return useSyncExternalStore(subscribe, runtimeTimeZone, () => null);
}
