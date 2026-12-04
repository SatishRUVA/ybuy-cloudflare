import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { ListingPoliciesView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlListingPoliciesPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/listing-policies"
      title="Listing policies"
      description="Review thresholds, photo rules, open windows and per-category permissions."
    >
      <ListingPoliciesView />
    </GatedPortalPage>
  );
}
