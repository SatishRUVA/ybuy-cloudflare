import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Quality } from "@/components/staff-app/supervisor/quality";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/quality">
      <Quality />
    </StaffAppPage>
  );
}
