import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { HealthView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlHealthPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/health"
      title="System health"
      description="Cron jobs, webhook backlog, email queue and reconciliation checks."
    >
      <HealthView />
    </GatedPortalPage>
  );
}
