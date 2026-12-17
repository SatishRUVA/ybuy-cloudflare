import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { AdminRequests } from "@/components/staff-app/supervisor/admin-requests";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/admin-requests">
      <AdminRequests />
    </StaffAppPage>
  );
}
