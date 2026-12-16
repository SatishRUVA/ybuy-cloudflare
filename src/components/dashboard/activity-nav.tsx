"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { snappy, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";

const items = [
  { id: "overview", label: "Overview", href: "/activity" },
  { id: "bookings", label: "Bookings", href: "/activity/bookings" },
  { id: "listings", label: "Listings", href: "/owner/listings" },
  { id: "earnings", label: "Earnings", href: "/owner/earnings" },
] as const;

export function ActivityNav({ current }: { current: (typeof items)[number]["id"] }) {
  const reduced = useReducedMotionPreference();
  return (
    <nav aria-label="Activity sections" className="grid grid-cols-4 gap-1 sm:flex">
      {items.map((item) => (
        <Link key={item.id} href={item.href} aria-current={current === item.id ? "page" : undefined}
          className={cn("relative isolate inline-flex min-h-11 items-center justify-center rounded-lg px-1 text-label-lg sm:px-4", current === item.id ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
          {current === item.id && <motion.span layoutId="activity-hub-pill" aria-hidden="true"
            className="absolute inset-0 -z-10 rounded-lg border border-primary/25 bg-selected"
            transition={reduced ? { duration: 0 } : snappy} />}
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
