import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { CallbackQueue } from "@/components/portal/support-views";
import { SupportOverview } from "@/components/staff/support-overview";

export const dynamic = "force-dynamic";

export default function AdminSupportPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/support"
      title="Support overview"
      description="Help and support, tech issues and disputes in one place: what's open, what's due and who's working."
    >
      <SupportOverview />
      <CallbackQueue />
    </GatedPortalPage>
  );
}
