import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Schedules } from "@/components/staff-app/supervisor/schedules";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/schedules">
      <Schedules />
    </StaffAppPage>
  );
}
