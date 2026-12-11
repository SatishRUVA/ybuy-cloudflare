"use client";

import { motion } from "motion/react";
import { ReadyLink as Link } from "@/components/ui/ready-link";
import { snappy, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";

export type NavItem = { id: string; label: string; count?: number; href: string };

export function SectionNav({
  label,
  items,
  current,
}: {
  label: string;
  items: NavItem[];
  current: string;
}) {
  const reducedMotion = useReducedMotionPreference();
  return (
    <nav aria-label={label} className="no-scrollbar flex gap-1 overflow-x-auto border-b border-border">
      {items.map((item) => {
        const active = item.id === current;
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative inline-flex min-h-11 shrink-0 items-center gap-1.5 px-3 text-label-lg whitespace-nowrap transition-colors",
              active ? "text-primary" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active ? (
              <motion.span
                layoutId="activity-section-pill"
                aria-hidden="true"
                className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary"
                transition={reducedMotion ? { duration: 0 } : snappy}
              />
            ) : null}
            <span className="relative z-10">{item.label}</span>
            {item.count !== undefined ? (
              <span className="relative z-10 text-label-sm text-muted-foreground tabular-nums">
                {item.count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
