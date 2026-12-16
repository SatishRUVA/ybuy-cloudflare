import type { MinRole } from "@/lib/staff/roles";
import {
  Activity,
  Banknote,
  CalendarDays,
  ClipboardList,
  Flag,
  Gavel,
  Gift,
  Headphones,
  Inbox,
  History,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Lock,
  MessageSquare,
  Percent,
  ReceiptText,
  RotateCcw,
  Scale,
  ScrollText,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Split,
  UsersRound,
  Waypoints,
  Star,
  Store,
  Truck,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

export type PortalId = "admin" | "control";

export type PortalNavItem = {
  key: string;
  label: string;
  icon: LucideIcon;
  href?: string;
  section?: string;
  /** Lowest role that sees the item; defaults to every staff member. */
  minRole?: MinRole;
};

export const PORTAL_NAV: Record<PortalId, PortalNavItem[]> = {
  admin: [
    { key: "support", label: "Support overview", icon: Headphones, href: "/admin/support", section: "Support" },
    { key: "cases", label: "Cases", icon: Inbox, href: "/admin/cases" },
    { key: "triage", label: "Triage", icon: Split, href: "/admin/triage", minRole: "supervisor" },
    { key: "team", label: "Team", icon: UsersRound, href: "/admin/team", minRole: "supervisor" },
    { key: "approvals", label: "Approvals", icon: ListChecks, href: "/admin/approvals", minRole: "supervisor" },
    { key: "dashboard", label: "Marketplace dashboard", icon: LayoutDashboard, href: "/admin", section: "Marketplace", minRole: "supervisor" },
    { key: "users", label: "Users", icon: Users, href: "/admin/users", section: "Marketplace" },
    { key: "owners", label: "Owners", icon: Store, href: "/admin/owners", minRole: "supervisor" },
    { key: "listings", label: "Listings", icon: ClipboardList, href: "/admin/listings", minRole: "supervisor" },
    { key: "bookings", label: "Bookings", icon: CalendarDays, href: "/admin/bookings" },
    { key: "auctions", label: "Auctions & bidding", icon: Gavel, href: "/admin/auctions", minRole: "supervisor" },
    {
      key: "transactions",
      label: "Transactions",
      icon: ReceiptText,
      href: "/admin/transactions",
      section: "Financials",
    },
    { key: "payouts", label: "Payouts", icon: Banknote, href: "/admin/payouts", minRole: "supervisor" },
    { key: "refunds", label: "Refunds", icon: RotateCcw, href: "/admin/refunds" },
    {
      key: "disputes",
      label: "Disputes",
      icon: Scale,
      href: "/admin/disputes",
      section: "Customer experience",
    },
    { key: "reviews", label: "Reviews & reports", icon: Star, href: "/admin/reviews", minRole: "supervisor" },
    { key: "promotions", label: "Promotions & rewards", icon: Gift, href: "/admin/promotions", minRole: "supervisor" },
    { key: "account", label: "My account", icon: UserRound, href: "/admin/account", section: "My account" },
  ],
  control: [
    { key: "overview", label: "Overview", icon: LayoutDashboard, href: "/control" },
    { key: "approvals", label: "Approvals", icon: ListChecks, href: "/control/approvals" },
    {
      key: "config",
      label: "Platform configuration",
      icon: SlidersHorizontal,
      href: "/control/config",
      section: "Rules",
    },
    { key: "fees", label: "Fees & commission", icon: Percent, href: "/control/fees" },
    { key: "listingpol", label: "Listing policies", icon: ClipboardList, href: "/control/listing-policies" },
    { key: "auctionrules", label: "Bidding rules", icon: Gavel, href: "/control/bidding-rules" },
    { key: "insurance", label: "Protection & insurance", icon: Shield, href: "/control/insurance" },
    { key: "delivery", label: "Delivery", icon: Truck, href: "/control/delivery" },
    { key: "supportsettings", label: "Support settings", icon: MessageSquare, href: "/control/support" },
    { key: "routing", label: "Queues & routing", icon: Waypoints, href: "/control/routing" },
    { key: "tax", label: "Tax", icon: Landmark, href: "/control/tax" },
    { key: "rewards", label: "Rewards & referrals", icon: Sparkles, href: "/control/rewards" },
    { key: "flags", label: "Feature flags", icon: Flag, href: "/control/flags" },
    { key: "staff", label: "Staff", icon: Users, href: "/control/staff", section: "Access" },
    { key: "history", label: "Configuration history", icon: History, href: "/control/history" },
    { key: "audit", label: "Audit log", icon: ScrollText, href: "/control/audit" },
    { key: "health", label: "System health", icon: Activity, href: "/control/health", section: "System" },
    { key: "security", label: "Security", icon: Lock, href: "/control/security" },
  ],
};

export function portalLabel(portal: PortalId): string {
  return portal === "admin" ? "YBuy Admin" : "Control center";
}

export function portalSubtitle(portal: PortalId): string {
  return portal === "admin" ? "Support and operations" : "Admin";
}

/** The page staff land on after signing in: agents start in support. */
export function portalHome(portal: PortalId, role: string | null | undefined): string {
  if (portal === "control") return "/control";
  return role === "agent" ? "/admin/support" : "/admin";
}

/** The nav item for a path, used by pages to check the role they need. */
export function navItemFor(path: string): PortalNavItem | undefined {
  return [...PORTAL_NAV.admin, ...PORTAL_NAV.control].find((item) => item.href === path);
}
