import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { RewardsControlView } from "@/components/portal/rewards-views";

export const dynamic = "force-dynamic";

export default function ControlRewardsPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/rewards"
      title="Rewards & referrals"
      description="Points rates, bonuses, caps, expiry and campaign windows. Flags are managed separately."
    >
      <RewardsControlView />
    </GatedPortalPage>
  );
}
