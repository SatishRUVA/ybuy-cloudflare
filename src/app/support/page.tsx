import { MyWork } from "@/components/staff-app/agent/my-work";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support">
      <MyWork />
    </StaffAppPage>
  );
}
