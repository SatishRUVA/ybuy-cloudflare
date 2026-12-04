import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { FeesView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlFeesPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/fees"
      title="Fees & commission"
      description="Renter and owner fees with a live example. The server calculates real amounts."
    >
      <FeesView />
    </GatedPortalPage>
  );
}
