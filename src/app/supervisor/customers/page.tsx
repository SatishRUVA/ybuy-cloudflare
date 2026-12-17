import { Customers } from "@/components/staff-app/agent/customers";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/customers">
      <Customers />
    </StaffAppPage>
  );
}
