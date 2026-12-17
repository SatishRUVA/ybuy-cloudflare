import type { StaffRole } from "@/lib/api/staff-auth";

/**
 * The three staff apps (docs/staff-apps-scenarios.md F1–F3). Each role signs in to exactly one:
 * Support agents use /support, Support supervisors /supervisor and Admins /admin.
 */
export type StaffAppId = "support" | "supervisor" | "admin";

export const APP_ROLE: Record<StaffAppId, StaffRole> = { support: "agent", supervisor: "admin", admin: "super_admin" };
export const APP_NAME: Record<StaffAppId, string> = { support: "YBuy Support", supervisor: "YBuy Support", admin: "YBuy Admin" };
export const APP_LABEL: Record<StaffAppId, string> = { support: "Support agent", supervisor: "Support supervisor", admin: "Admin" };

export function appForRole(role: string | null | undefined): StaffAppId | null {
  return role === "agent" ? "support" : role === "admin" ? "supervisor" : role === "super_admin" ? "admin" : null;
}

export type NavIcon =
  | "home" | "inbox" | "chart" | "triage" | "approvals" | "team" | "messages" | "audit" | "fees" | "rules"
  | "users" | "people" | "hours" | "routing" | "caserules" | "staff" | "macros" | "privacy" | "phone"
  | "customer" | "search" | "book" | "refund" | "card" | "payout" | "flag" | "id" | "takedown" | "lock"
  | "quality" | "calendar" | "megaphone" | "request" | "analytics" | "moderation" | "category" | "promo"
  | "template" | "roles" | "switch" | "health";

export type NavEntry =
  | { kind: "link"; href: string; label: string; icon: NavIcon; count?: "open" | "triage" | "approvals" }
  | { kind: "section"; label: string }
  | { kind: "queues"; label: string }
  | { kind: "streams" };

export type StaffTeam = "support" | "finance" | "trust" | "engineering" | "leadership";

const link = (href: string, label: string, icon: NavIcon, count?: "open" | "triage" | "approvals"): NavEntry =>
  ({ kind: "link", href, label, icon, ...(count ? { count } : {}) });
const section = (label: string): NavEntry => ({ kind: "section", label });

/** Agent sidebars follow the agent's team (prototype NAV_AGENT). */
const AGENT_NAV: Record<"support" | "finance" | "trust", NavEntry[]> = {
  support: [
    link("/support", "My work", "home"),
    link("/support/cases", "Cases", "inbox", "open"),
    link("/support/call-backs", "Call backs", "phone"),
    section("Look up"),
    link("/support/customers", "Customers", "customer"),
    link("/support/bookings", "Bookings and payments", "search"),
    link("/support/help-articles", "Help articles", "book"),
    { kind: "queues", label: "My team’s queues" },
    section("Records"),
    link("/support/performance", "My performance", "chart"),
  ],
  finance: [
    link("/support", "My work", "home"),
    link("/support/cases", "Cases", "inbox", "open"),
    section("Finance"),
    link("/support/refunds", "Refunds", "refund"),
    link("/support/chargebacks", "Chargebacks", "card"),
    link("/support/payouts", "Payouts", "payout"),
    section("Look up"),
    link("/support/bookings", "Bookings and payments", "search"),
    link("/support/customers", "Customers", "customer"),
    { kind: "queues", label: "My team’s queues" },
    section("Records"),
    link("/support/performance", "My performance", "chart"),
  ],
  trust: [
    link("/support", "My work", "home"),
    link("/support/cases", "Cases", "inbox", "open"),
    section("Trust & safety"),
    link("/support/risk-flags", "Risk flags", "flag"),
    link("/support/id-reviews", "ID reviews", "id"),
    link("/support/takedowns", "Reports and takedowns", "takedown"),
    link("/support/restrictions", "Restrictions and appeals", "lock"),
    section("Look up"),
    link("/support/customers", "Customers", "customer"),
    link("/support/bookings", "Bookings and payments", "search"),
    { kind: "queues", label: "My team’s queues" },
    section("Records"),
    link("/support/performance", "My performance", "chart"),
  ],
};

const SUPERVISOR_NAV: NavEntry[] = [
  link("/supervisor", "Overview", "home"),
  link("/supervisor/triage", "Triage", "triage", "triage"),
  link("/supervisor/cases", "All cases", "inbox", "open"),
  link("/supervisor/approvals", "Approvals and appeals", "approvals", "approvals"),
  link("/supervisor/team", "Team", "team"),
  link("/supervisor/quality", "Quality reviews", "quality"),
  link("/supervisor/schedules", "Schedules", "calendar"),
  link("/supervisor/announcements", "Announcements", "megaphone"),
  section("Look up"),
  link("/supervisor/customers", "Customers", "customer"),
  link("/supervisor/bookings", "Bookings and payments", "search"),
  link("/supervisor/help-articles", "Help articles", "book"),
  { kind: "queues", label: "Queues" },
  { kind: "streams" },
  section("Records"),
  link("/supervisor/reports", "Quality and reports", "chart"),
  link("/supervisor/messages", "Messages sent to customers", "messages"),
  link("/supervisor/activity", "Activity log", "audit"),
  link("/supervisor/admin-requests", "Requests to admin", "request"),
];

/** /admin/users, /admin/promotions … are the older marketplace tools, so new pages use their own paths. */
const ADMIN_NAV: NavEntry[] = [
  link("/admin", "Overview", "home"),
  link("/admin/analytics", "Analytics", "analytics"),
  section("Marketplace"),
  link("/admin/fees", "Fees and pricing", "fees"),
  link("/admin/listing-rules", "Listing rules", "rules"),
  link("/admin/accounts", "Customer accounts", "users"),
  link("/admin/moderation", "Moderation", "moderation"),
  link("/admin/categories", "Categories and banned items", "category"),
  link("/admin/discounts", "Promotions", "promo"),
  link("/admin/who-uses-ybuy", "Who uses YBuy", "people"),
  section("Support setup"),
  link("/admin/support-hours", "Support hours", "hours"),
  link("/admin/routing", "Queues and routing", "routing"),
  link("/admin/case-rules", "Case rules", "caserules"),
  link("/admin/staff", "Staff and org chart", "staff"),
  link("/admin/saved-replies", "Saved replies", "macros"),
  link("/admin/templates", "Message templates", "template"),
  section("Platform"),
  link("/admin/roles", "Roles and permissions", "roles"),
  link("/admin/switches", "Feature switches", "switch"),
  link("/admin/health", "Service health", "health"),
  section("Data"),
  link("/admin/privacy", "Privacy and data", "privacy"),
  link("/admin/messages", "Messages sent to customers", "messages"),
  link("/admin/activity", "Activity log", "audit"),
];

export function navFor(app: StaffAppId, team?: string | null): NavEntry[] {
  if (app === "supervisor") return SUPERVISOR_NAV;
  if (app === "admin") return ADMIN_NAV;
  return AGENT_NAV[team === "finance" || team === "trust" ? team : "support"];
}

/** Every page path an app owns (used by tests to check each one renders). */
export function appPaths(app: StaffAppId): string[] {
  const teams = app === "support" ? (["support", "finance", "trust"] as const) : ([null] as const);
  const all = teams.flatMap((t) => navFor(app, t)).flatMap((e) => (e.kind === "link" ? [e.href] : []));
  return [...new Set(all)];
}

/** Where an app's case list lives (agents and supervisors only). */
export const CASES_PATH: Record<StaffAppId, string | null> = {
  support: "/support/cases",
  supervisor: "/supervisor/cases",
  admin: null,
};

export const STREAMS = [
  { id: "help", label: "Help & support", sub: "Questions, bookings, payments, payouts, call backs, safety" },
  { id: "tech", label: "Tech issues", sub: "Bugs and app problems" },
  { id: "disputes", label: "Disputes", sub: "Damage, refunds, late returns, chargebacks" },
] as const;
