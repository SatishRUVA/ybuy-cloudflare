import { CirclePlus, Compass, Gavel, ReceiptText, UserRound, type LucideIcon } from "lucide-react";

import type { AccountMode } from "@/lib/api/schemas/profile";

export type NavItem = {
  href: string;
  label: string;
  /** Extra path prefixes that mark this item active. */
  activePrefixes?: string[];
};

/** Desktop primary navigation (audit I8: one header for every screen). */
export const primaryNav: NavItem[] = [
  { href: "/", label: "Explore", activePrefixes: ["/search", "/listings"] },
  { href: "/bids", label: "Live bids" },
  { href: "/activity", label: "Activity", activePrefixes: ["/owner", "/bookings"] },
  { href: "/requests", label: "Requests" },
  { href: "/messages", label: "Messages" },
];

export type BottomNavItem = NavItem & { icon: LucideIcon };

/** Mobile bottom navigation, adopted from screen 18 (audit I9). */
export const bottomNav: BottomNavItem[] = [
  { href: "/", label: "Explore", icon: Compass, activePrefixes: ["/search", "/listings"] },
  { href: "/bids", label: "Bids", icon: Gavel },
  {
    href: "/owner/listings/new/photos",
    label: "List",
    icon: CirclePlus,
    activePrefixes: ["/owner/listings/new"],
  },
  {
    href: "/activity",
    label: "Activity",
    icon: ReceiptText,
    activePrefixes: ["/owner", "/bookings"],
  },
  {
    href: "/account",
    label: "Account",
    icon: UserRound,
    activePrefixes: ["/notifications", "/help"],
  },
];

/**
 * Routes where a sticky action bar (Book, Continue, Place bid…) takes the bottom slot on mobile,
 * so the bottom nav is hidden.
 */
const HIDE_BOTTOM_NAV: RegExp[] = [
  /^\/sign-in/,
  /^\/onboarding/,
  /^\/listings\/[^/]+(\/bid)?$/,
  /^\/book\//,
  /^\/owner\/listings\/new/,
  /^\/messages\/.+/,
  /^\/bookings\/[^/]+\/(handoff|payment|dispute)/,
];

export function showsBottomNav(pathname: string): boolean {
  return !HIDE_BOTTOM_NAV.some((re) => re.test(pathname));
}

export function isActive(pathname: string, item: NavItem): boolean {
  if (item.href === "/") {
    return pathname === "/" || (item.activePrefixes ?? []).some((p) => pathname.startsWith(p));
  }
  // "/owner/listings/new" belongs to List, not Activity.
  if (
    (item.href === "/activity" || item.href === "/owner") &&
    pathname.startsWith("/owner/listings/new")
  ) {
    return false;
  }
  return [item.href, ...(item.activePrefixes ?? [])].some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/** "Activity" opens the dashboard for the current mode (Renting → /activity, Owning → /owner). */
export function withModeHome<T extends NavItem>(items: T[], mode: AccountMode | null): T[] {
  if (mode !== "owning") return items;
  return items.map((item) =>
    item.href === "/activity"
      ? { ...item, href: "/owner", activePrefixes: ["/activity", ...(item.activePrefixes ?? [])] }
      : item,
  );
}
