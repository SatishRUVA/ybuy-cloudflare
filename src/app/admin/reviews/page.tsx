import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { ReviewsView } from "@/components/portal/support-views";

export const dynamic = "force-dynamic";

export default function AdminReviewsPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/reviews"
      title="Reviews & reports"
      description="Moderate reviews, reports and automatic flags. Hiding a review removes it from the average; every decision keeps a reason."
    >
      <ReviewsView />
    </GatedPortalPage>
  );
}
