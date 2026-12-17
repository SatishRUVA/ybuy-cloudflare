import { SavedReplies } from "@/components/staff-app/admin/saved-replies";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="admin" path="/admin/saved-replies">
      <SavedReplies />
    </StaffAppPage>
  );
}
