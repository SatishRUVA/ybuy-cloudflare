import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { FlagsView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlFlagsPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/flags"
      title="Feature flags"
      description="Environment, rollout and emergency controls for registered flags."
    >
      <FlagsView />
    </GatedPortalPage>
  );
}
