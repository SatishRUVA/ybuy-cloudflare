import { Activity } from "@/components/staff-app/records/activity";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/activity">
      <Activity />
    </StaffAppPage>
  );
}
