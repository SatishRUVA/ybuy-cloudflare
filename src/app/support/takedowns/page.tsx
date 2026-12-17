import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Takedowns } from "@/components/staff-app/trust/takedowns";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/takedowns">
      <Takedowns />
    </StaffAppPage>
  );
}
