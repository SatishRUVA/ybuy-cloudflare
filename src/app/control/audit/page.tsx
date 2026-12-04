import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { AuditView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlAuditPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/audit"
      title="Audit log"
      description="Staff actions and refusals across every control module."
    >
      <AuditView />
    </GatedPortalPage>
  );
}
