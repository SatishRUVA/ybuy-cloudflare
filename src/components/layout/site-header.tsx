"use client";

import Link from "next/link";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { useDashboardBadges } from "@/lib/queries/use-dashboard-badges";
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
  const { data: badges } = useDashboardBadges(!!signedIn);
  const activityCount = badges ? badges.renting + badges.owning : 0;

  return (
    <header data-site-header className="sticky top-0 z-40 border-b border-border bg-card/95 backdrop-blur-sm">
      <div className="mx-auto flex min-h-16 w-full max-w-page items-center gap-2 px-3 lg:gap-3 lg:px-5">
        <Logo />
        <PrimaryNav unreadMessages={signedIn?.unread.messages ?? 0} activityCount={activityCount} mode={signedIn?.mode ?? null} />
        <div className="ml-auto flex min-w-0 items-center gap-1 lg:gap-2">
          {devSlot}
          <Link href="/help" className="hidden min-h-11 items-center rounded-md px-2 text-label-lg text-muted-foreground hover:bg-surface-low hover:text-foreground lg:inline-flex">
            Help
          </Link>
          <div className="hidden sm:block">
            <LocationChip />
          </div>
          <HeaderActions viewer={resolved} />
        </div>
      </div>
    </header>
  );
}
