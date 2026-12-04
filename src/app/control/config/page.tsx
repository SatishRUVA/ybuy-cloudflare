import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { ConfigView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlConfigPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/config"
      title="Platform configuration"
      description="Every versioned setting with its current value, version and change history."
    >
      <ConfigView />
    </GatedPortalPage>
  );
}
