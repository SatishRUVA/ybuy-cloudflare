import { AdminAnalytics } from "@/components/staff-app/admin/analytics";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="admin" path="/admin/analytics">
      <AdminAnalytics />
    </StaffAppPage>
  );
}
