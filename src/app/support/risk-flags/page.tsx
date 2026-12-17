import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { RiskFlags } from "@/components/staff-app/trust/risk-flags";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/risk-flags">
      <RiskFlags />
    </StaffAppPage>
  );
}
