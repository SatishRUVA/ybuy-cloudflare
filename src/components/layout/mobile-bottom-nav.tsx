"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { CountBadge } from "@/components/ui/count-badge";
import { isProtectedPath } from "@/lib/auth/routes";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { snappy, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";
import { useViewer } from "@/lib/queries/use-viewer";
import { useDashboardBadges } from "@/lib/queries/use-dashboard-badges";
import { bottomNav, isActive, showsBottomNav, withModeHome } from "./nav-config";

/**
 * Mobile tab bar (below lg). Active tab: primary colour + heavier icon stroke + top indicator +
 * aria-current, so selection is never colour-only. Renders a spacer so content isn't covered.
 */
export function MobileBottomNav() {
  const pathname = usePathname();
  const reducedMotion = useReducedMotionPreference();
  const { data: viewer } = useViewer();
  const hydrated = useHydrated();
  const signedIn = hydrated && viewer?.status === "signed-in" ? viewer : null;
  const { data: badges } = useDashboardBadges(!!signedIn);
  if (!signedIn || !showsBottomNav(pathname)) return null;
  const items = withModeHome(bottomNav, signedIn?.mode ?? null);
  return (
    <>
      <div aria-hidden="true" data-mobile-nav className="h-16 lg:hidden" />
      <nav
        aria-label="Mobile"
        data-mobile-nav
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-safe lg:hidden"
      >
        <ul className="mx-auto flex h-16 max-w-lg items-stretch justify-around px-2">
          {items.map(({ icon: Icon, ...item }) => {
            const active = isActive(pathname, item);
            const isActivity = item.label === "Activity";
            const count = item.href === "/messages"
              ? signedIn?.unread.messages ?? 0
              : isActivity && badges ? badges.renting + badges.owning : 0;
            return (
              <li key={item.href} className="flex flex-1">
                <Link
                  href={item.href}
                  prefetch={isProtectedPath(item.href) ? false : undefined}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 text-label-sm transition-colors",
                    active ? "text-accent-text" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {active ? (
                    <motion.span
                      layoutId="mobile-navigation-pill"
                      aria-hidden="true"
                      className="absolute inset-x-1 top-1 bottom-1 rounded-xl bg-accent-light"
                      transition={reducedMotion ? { duration: 0 } : snappy}
                    />
                  ) : null}
                  <Icon aria-hidden="true" className="relative z-10 size-6" strokeWidth={active ? 2.5 : 1.75} />
                  <span className={cn("relative z-10", active && "font-semibold")}>{item.label}</span>
                  <motion.span
                    key={count}
                    className="absolute top-0 right-1 z-10"
                    initial={reducedMotion ? false : { opacity: 0, y: 3 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={reducedMotion ? { duration: 0 } : snappy}
                  >
                    <CountBadge count={count} className="h-4 min-w-4 px-1 text-label-sm" />
                  </motion.span>
                  {count > 0 ? <span className="sr-only">, {count} {isActivity ? "activity items" : "unread"}</span> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
