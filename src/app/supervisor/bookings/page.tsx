import { BookingsLookup } from "@/components/staff-app/agent/bookings-lookup";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/bookings">
      <BookingsLookup />
    </StaffAppPage>
  );
}
