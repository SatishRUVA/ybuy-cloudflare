import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { ApprovalsView } from "@/components/staff/team-approvals";

export const dynamic = "force-dynamic";

export default function AdminApprovalsPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/approvals"
      title="Approvals"
      description="Refunds over an agent's limit. Supervisors approve up to their own limit; anything larger needs an Admin."
    >
      <ApprovalsView />
    </GatedPortalPage>
  );
}
