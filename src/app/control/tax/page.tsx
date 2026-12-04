import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { TaxView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlTaxPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/tax"
      title="Tax"
      description="Jurisdiction rates and taxable categories, applied on the server."
    >
      <TaxView />
    </GatedPortalPage>
  );
}
