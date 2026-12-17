import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Triage } from "@/components/staff-app/supervisor/triage";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/triage">
      <Triage />
    </StaffAppPage>
  );
}
