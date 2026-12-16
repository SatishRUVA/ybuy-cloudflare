import Link from "next/link";
import { ArrowRight, Search, ShieldCheck } from "lucide-react";
import { PORTAL_NAV, portalLabel, type PortalId } from "./portal-nav";
import type { StaffSession } from "@/lib/api/staff-auth";
import { hasRole, roleLabel } from "@/lib/staff/roles";

/** Landing view for both portals. Counts and charts arrive with their modules in 13e–13l. */
export function PortalHome({ portal, session }: { portal: PortalId; session: StaffSession }) {
  const modules = PORTAL_NAV[portal].filter((item) => hasRole(session.role, item.minRole) && item.key !== "dashboard" && item.key !== "overview").slice(0, 6);
  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-card p-6 md:p-8">
        <p className="text-label-md uppercase tracking-wide text-muted-foreground">{portalLabel(portal)}</p>
        <h1 className="mt-2 text-display-sm text-foreground">
          Welcome, {session.email?.split("@")[0] ?? "staff member"}.
        </h1>
        <p className="mt-2 max-w-2xl text-body-lg text-muted-foreground">
          Search across the marketplace from the bar above, or open a module below. Actions use
          reason codes and are recorded against your staff account.
        </p>
        <div className="mt-5 flex flex-wrap gap-2 text-label-md">
          <span className="inline-flex items-center gap-2 rounded-full bg-selected px-3 py-1.5 text-selected-foreground">
            {session.role === "super_admin" ? <ShieldCheck aria-hidden="true" className="size-4" /> : <Search aria-hidden="true" className="size-4" />}
            {roleLabel(session.role)} session
          </span>
        </div>
      </section>
      <section aria-labelledby="portal-modules">
        <h2 id="portal-modules" className="text-title-lg text-foreground">Modules</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {modules.map((item) => (
            <div
              key={item.key}
              className="flex items-center gap-3 rounded-lg border border-border bg-card p-4"
            >
              <item.icon aria-hidden="true" className="size-5 text-muted-foreground" />
              <span className="flex-1 text-label-md">{item.label}</span>
              <ArrowRight aria-hidden="true" className="size-4 text-muted-foreground" />
            </div>
          ))}
        </div>
        <p className="mt-4 text-body-sm text-muted-foreground">
          Module pages appear as each staff sub-phase is enabled. This view does not show customer
          data until you search or open a record.
        </p>
        <Link href="/help" className="mt-2 inline-block text-label-md text-primary underline">
          Back to YBuy
        </Link>
      </section>
    </div>
  );
}
