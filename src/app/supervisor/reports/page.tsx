import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Reports } from "@/components/staff-app/supervisor/reports";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/reports">
      <Reports />
    </StaffAppPage>
  );
}
