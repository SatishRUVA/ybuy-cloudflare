"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CountBadge } from "@/components/ui/count-badge";
import { isProtectedPath } from "@/lib/auth/routes";
import { cn } from "@/lib/utils/cn";
import type { AccountMode } from "@/lib/api/schemas/profile";
import { isActive, primaryNav, withModeHome } from "./nav-config";

type PrimaryNavProps = { unreadMessages: number; mode: AccountMode | null };

/** Desktop (lg+) primary navigation. Active item: sage tint + aria-current + medium weight. */
export function PrimaryNav({ unreadMessages, mode }: PrimaryNavProps) {
  const pathname = usePathname();
  return (
    <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
      {withModeHome(primaryNav, mode).map((item) => {
        const active = isActive(pathname, item);
        const count = item.href === "/messages" ? unreadMessages : 0;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={isProtectedPath(item.href) ? false : undefined}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center gap-1.5 rounded-md px-3.5 text-label-lg transition-colors",
              active
                ? "bg-selected text-selected-foreground underline decoration-2 underline-offset-8"
                : "text-muted-foreground hover:bg-surface-low hover:text-foreground",
            )}
          >
            {item.label}
            <CountBadge count={count} />
            {count > 0 ? <span className="sr-only">, {count} unread</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
