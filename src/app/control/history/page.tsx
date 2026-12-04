import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { HistoryView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlHistoryPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/history"
      title="Configuration history"
      description="Every version, schedule, cancellation and revert."
    >
      <HistoryView />
    </GatedPortalPage>
  );
}
