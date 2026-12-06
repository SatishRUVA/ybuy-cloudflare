import {
  Activity,
  Banknote,
  CalendarDays,
  ClipboardList,
  Flag,
  Gavel,
  Gift,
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
  superAdminOnly?: boolean;
};

export const PORTAL_NAV: Record<PortalId, PortalNavItem[]> = {
  admin: [
    { key: "dashboard", label: "Dashboard", icon: LayoutDashboard, href: "/admin" },
    { key: "users", label: "Users", icon: Users, href: "/admin/users", section: "Marketplace" },
    { key: "owners", label: "Owners", icon: Store, href: "/admin/owners" },
    { key: "listings", label: "Listings", icon: ClipboardList, href: "/admin/listings" },
    { key: "bookings", label: "Bookings", icon: CalendarDays, href: "/admin/bookings" },
    { key: "auctions", label: "Auctions & bidding", icon: Gavel, href: "/admin/auctions" },
    {
      key: "transactions",
      label: "Transactions",
      icon: ReceiptText,
      href: "/admin/transactions",
      section: "Financials",
    },
    { key: "payouts", label: "Payouts", icon: Banknote, href: "/admin/payouts" },
    { key: "refunds", label: "Refunds", icon: RotateCcw, href: "/admin/refunds" },
    {
      key: "disputes",
      label: "Disputes",
      icon: Scale,
      href: "/admin/disputes",
      section: "Customer experience",
    },
    { key: "support", label: "Support", icon: MessageSquare, href: "/admin/support" },
    { key: "reviews", label: "Reviews & reports", icon: Star, href: "/admin/reviews" },
    { key: "promotions", label: "Promotions & rewards", icon: Gift, href: "/admin/promotions" },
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
  return portal === "admin" ? "Operations" : "Super Admin";
}
