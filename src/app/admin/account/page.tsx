import { AccountView } from "@/components/portal/account-view";
import { GatedPortalPage } from "@/components/portal/gated-portal-page";

export const dynamic = "force-dynamic";

export default function AdminAccountPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/account"
      title="My account"
      description="Your staff role, limits and sign-in details, as recorded by the server."
    >
      <AccountView />
    </GatedPortalPage>
  );
}
