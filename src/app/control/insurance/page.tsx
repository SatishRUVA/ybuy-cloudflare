import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { InsuranceView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlInsurancePage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/insurance"
      title="Protection & insurance"
      description="Protection plans and masked Vault references for insurer credentials."
    >
      <InsuranceView />
    </GatedPortalPage>
  );
}
