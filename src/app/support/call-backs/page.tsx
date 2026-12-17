import { CallBacks } from "@/components/staff-app/agent/call-backs";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/call-backs">
      <CallBacks />
    </StaffAppPage>
  );
}
