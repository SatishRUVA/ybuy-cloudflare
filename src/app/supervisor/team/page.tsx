import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Team } from "@/components/staff-app/supervisor/team";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/team">
      <Team />
    </StaffAppPage>
  );
}
