import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { SecurityView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlSecurityPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/security"
      title="Security"
      description="Session policy summary and links to staff access and the audit log."
    >
      <SecurityView />
    </GatedPortalPage>
  );
}
