import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { BiddingRulesView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlBiddingRulesPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/bidding-rules"
      title="Bidding rules"
      description="Bid floors, caps, steps and visibility with a live daily-rate example."
    >
      <BiddingRulesView />
    </GatedPortalPage>
  );
}
