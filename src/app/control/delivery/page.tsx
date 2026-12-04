import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { DeliveryView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlDeliveryPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/delivery"
      title="Delivery"
      description="Delivery availability, distance, fees and scheduling rules."
    >
      <DeliveryView />
    </GatedPortalPage>
  );
}
