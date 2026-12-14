"use client";

import { useHydrated } from "@/lib/hooks/use-hydrated";
import { useRealtimeUnread } from "@/lib/queries/use-realtime-unread";
import { useViewer } from "@/lib/queries/use-viewer";
import { HeaderActions } from "./header-actions";
import { LocationChip } from "./location-chip";
import { Logo } from "./logo";
import { PrimaryNav } from "./primary-nav";

/** Session-aware site header used on every consumer screen (audit I8). */
export function SiteHeader({ devSlot }: { devSlot?: React.ReactNode } = {}) {
  const { data: viewer, isError } = useViewer();
  const hydrated = useHydrated();
  // If the session lookup fails, fall back to the signed-out header rather than a broken one.
  const resolved = !hydrated ? undefined : isError ? ({ status: "signed-out" } as const) : viewer;
  const signedIn = resolved?.status === "signed-in" ? resolved : null;
  useRealtimeUnread(signedIn?.user.id ?? null);

  return (
    <header data-site-header className="sticky top-0 z-40 border-b border-border bg-card/95 backdrop-blur-sm">
      <div className="mx-auto flex h-16 w-full max-w-page items-center justify-between gap-3 px-4 lg:px-8">
        <Logo />
        <PrimaryNav unreadMessages={signedIn?.unread.messages ?? 0} mode={signedIn?.mode ?? null} />
        <div className="flex min-w-0 items-center gap-2">
          {devSlot}
          <LocationChip />
          <HeaderActions viewer={resolved} />
        </div>
      </div>
    </header>
  );
}
