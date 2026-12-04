import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { ApprovalsView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlApprovalsPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/approvals"
      title="Approvals"
      description="Requests above an admin's limit. Decisions and reasons are recorded on the server."
    >
      <ApprovalsView />
    </GatedPortalPage>
  );
}
