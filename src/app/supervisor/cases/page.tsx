import { CasesWorkspace } from "@/components/staff-app/cases/cases-workspace";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/cases">
      <CasesWorkspace supervisor />
    </StaffAppPage>
  );
}
