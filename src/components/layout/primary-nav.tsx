"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { CountBadge } from "@/components/ui/count-badge";
import { isProtectedPath } from "@/lib/auth/routes";
import { snappy, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";
import type { AccountMode } from "@/lib/api/schemas/profile";
import { isActive, primaryNav, withModeHome } from "./nav-config";

type PrimaryNavProps = { unreadMessages: number; activityCount: number; mode: AccountMode | null };

/** Desktop (lg+) primary navigation. Active item: sage tint + aria-current + medium weight. */
export function PrimaryNav({ unreadMessages, activityCount, mode }: PrimaryNavProps) {
  const pathname = usePathname();
  const reducedMotion = useReducedMotionPreference();
  return (
    <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
      {withModeHome(primaryNav, mode).map((item) => {
        const active = isActive(pathname, item);
        const isActivity = item.label === "Activity";
        const count = item.href === "/messages" ? unreadMessages : isActivity ? activityCount : 0;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={isProtectedPath(item.href) ? false : undefined}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative inline-flex min-h-11 items-center gap-1.5 rounded-md px-3.5 text-label-lg transition-colors",
              active
                ? "text-selected-foreground"
                : "text-muted-foreground hover:bg-surface-low hover:text-foreground",
            )}
          >
            {active ? (
              <motion.span
                layoutId="primary-navigation-pill"
                aria-hidden="true"
                className="absolute inset-0 rounded-md bg-selected"
                transition={reducedMotion ? { duration: 0 } : snappy}
              />
            ) : null}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {item.label}
              <motion.span
                key={count}
                initial={reducedMotion ? false : { opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reducedMotion ? { duration: 0 } : snappy}
              >
                <CountBadge count={count} />
              </motion.span>
            </span>
            {count > 0 ? <span className="sr-only">, {count} {isActivity ? "activity items" : "unread"}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
