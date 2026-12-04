import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { OwnersView } from "@/components/portal/marketplace-views";

export const dynamic = "force-dynamic";

export default function AdminOwnersPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/owners"
      title="Owners"
      description="Payout status, held earnings and rental history. Payout status is read-only and comes from Stripe."
    >
      <OwnersView />
    </GatedPortalPage>
  );
}
