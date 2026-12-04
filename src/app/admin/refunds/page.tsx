import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { RefundsView } from "@/components/portal/money-views";

export const dynamic = "force-dynamic";

export default function AdminRefundsPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/refunds"
      title="Refunds"
      description="Refund requests and history. Stripe execution runs through Control approvals, never from this screen."
    >
      <RefundsView />
    </GatedPortalPage>
  );
}
