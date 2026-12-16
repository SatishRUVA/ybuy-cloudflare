import { redirect } from "next/navigation";
import { staffSignInUrl } from "@/lib/auth/redirect";
import { PortalMessage } from "@/components/portal/portal-message";
import { AdminDashboardStats } from "@/components/portal/marketplace-views";
import { PortalShell } from "@/components/portal/portal-shell";
import { loadPortalPage } from "@/lib/auth/portal-page";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const access = await loadPortalPage("admin");
  if (access.status === "sign_in") redirect(staffSignInUrl("/admin"));
  // Agents work in support; the marketplace dashboard is for supervisors and admins.
  if (access.status === "ready" && access.session.role === "agent") redirect("/admin/support");
  return (
    <PortalShell portal="admin" session={access.status === "ready" ? access.session : null}>
      {access.status === "ready" ? (
        <AdminDashboardStats />
      ) : (
        <PortalMessage kind={access.kind} />
      )}
    </PortalShell>
  );
}
