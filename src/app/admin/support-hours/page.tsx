import { SupportHours } from "@/components/staff-app/admin/support-hours";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="admin" path="/admin/support-hours">
      <SupportHours />
    </StaffAppPage>
  );
}
