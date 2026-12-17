import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { SupervisorOverview } from "@/components/staff-app/supervisor/overview";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor">
      <SupervisorOverview />
    </StaffAppPage>
  );
}
