import { Suspense } from "react";
import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { CasesWorkspace } from "@/components/staff/cases-workspace";

export const dynamic = "force-dynamic";

export default function AdminTriagePage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/triage"
      title="Triage"
      description="Cases on the same booking as another case, with legal words, from restricted accounts or with no matching rule."
    >
      <Suspense>
        <CasesWorkspace mode="triage" />
      </Suspense>
    </GatedPortalPage>
  );
}
