import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { PayoutsView } from "@/components/portal/money-views";

export const dynamic = "force-dynamic";

export default function AdminPayoutsPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/payouts"
      title="Payouts"
      description="Owner transfers with their current status and failure reasons. Failed transfers can be scheduled again."
    >
      <PayoutsView />
    </GatedPortalPage>
  );
}
