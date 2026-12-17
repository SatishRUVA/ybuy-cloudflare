import { StaffAppPage } from "@/components/staff-app/staff-app-page";
import { IdReviews } from "@/components/staff-app/trust/id-reviews";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="support" path="/support/id-reviews">
      <IdReviews />
    </StaffAppPage>
  );
}
