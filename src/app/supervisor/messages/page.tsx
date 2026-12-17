import { Messages } from "@/components/staff-app/records/messages";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/messages">
      <Messages />
    </StaffAppPage>
  );
}
