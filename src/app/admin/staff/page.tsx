import { AdminStaff } from "@/components/staff-app/admin/staff";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="admin" path="/admin/staff">
      <AdminStaff />
    </StaffAppPage>
  );
}
