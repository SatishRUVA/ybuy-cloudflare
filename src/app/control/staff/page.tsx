import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { StaffView } from "@/components/portal/control-views";

export const dynamic = "force-dynamic";

export default function ControlStaffPage() {
  return (
    <GatedPortalPage
      portal="control"
      path="/control/staff"
      title="Staff"
      description="Roles, status and refund limits for staff accounts."
    >
      <StaffView />
    </GatedPortalPage>
  );
}
