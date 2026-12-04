import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { DisputesView } from "@/components/portal/disputes-view";

export const dynamic = "force-dynamic";

export default function AdminDisputesPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/disputes"
      title="Disputes"
      description="Cases from the Help centre and from staff. Contact details stay masked until a logged Reveal."
    >
      <DisputesView />
    </GatedPortalPage>
  );
}
