import { HelpArticles } from "@/components/staff-app/agent/help-articles";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <StaffAppPage app="supervisor" path="/supervisor/help-articles">
      <HelpArticles />
    </StaffAppPage>
  );
}
