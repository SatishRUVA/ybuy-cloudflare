import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { TeamView } from "@/components/staff/team-approvals";

export const dynamic = "force-dynamic";

export default function AdminTeamPage() {
  return (
    <GatedPortalPage portal="admin" path="/admin/team" title="Team" description="Who's available, how many open cases each person has and their capacity.">
      <TeamView />
    </GatedPortalPage>
  );
}
