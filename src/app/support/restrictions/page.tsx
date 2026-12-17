import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { Restrictions } from "@/components/staff-app/trust/restrictions";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/restrictions">
      <Restrictions />
    </StaffAppPage>
  );
}
