import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Approvals } from "@/components/staff-app/supervisor/approvals";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/approvals">
      <Approvals />
    </StaffAppPage>
  );
}
