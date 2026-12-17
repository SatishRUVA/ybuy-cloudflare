import { Payouts } from "@/components/staff-app/finance/payouts";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/payouts">
      <Payouts />
    </StaffAppPage>
  );
}
