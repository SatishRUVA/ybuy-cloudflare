import { CaseRules } from "@/components/staff-app/admin/case-rules";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="admin" path="/admin/case-rules">
      <CaseRules />
    </StaffAppPage>
  );
}
