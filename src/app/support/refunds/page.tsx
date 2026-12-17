import { Refunds } from "@/components/staff-app/finance/refunds";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/refunds">
      <Refunds />
    </StaffAppPage>
  );
}
