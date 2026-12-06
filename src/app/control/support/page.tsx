import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { SupportConfigView } from "@/components/portal/support-config-view";

export const dynamic = "force-dynamic";

export default function ControlSupportPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/support"
      title="Support settings"
      description="Manage support hours, holidays, contact details and callbacks."
    >
      <SupportConfigView />
    </GatedPortalPage>
  );
}
