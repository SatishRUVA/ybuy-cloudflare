import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { SupportInboxView } from "@/components/portal/support-views";

export const dynamic = "force-dynamic";

export default function AdminSupportPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/support"
      title="Support"
      description="Tickets from Help, email replies and staff. Reply, escalate and resolve with a recorded cause; customer contact details stay masked."
    >
      <SupportInboxView />
    </GatedPortalPage>
  );
}
