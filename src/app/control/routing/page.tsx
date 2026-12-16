import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { RoutingView } from "@/components/staff/routing-view";

export const dynamic = "force-dynamic";

export default function ControlRoutingPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/routing"
      title="Queues & routing"
      description="Reply targets, automatic assignment and the rules that send each new request to a queue."
    >
      <RoutingView />
    </GatedPortalPage>
  );
}
