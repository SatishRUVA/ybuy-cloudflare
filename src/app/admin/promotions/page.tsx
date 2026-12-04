import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { PromotionsView } from "@/components/portal/rewards-views";

export const dynamic = "force-dynamic";

export default function AdminPromotionsPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/promotions"
      title="Promotions & rewards"
      description="Points activity, campaigns and referrals. Points are decided by the service; staff can hold suspicious balances."
    >
      <PromotionsView />
    </GatedPortalPage>
  );
}
