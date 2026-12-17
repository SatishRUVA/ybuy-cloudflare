import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Announcements } from "@/components/staff-app/supervisor/announcements";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/announcements">
      <Announcements />
    </StaffAppPage>
  );
}
