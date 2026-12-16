import { Suspense } from "react";
import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { CasesWorkspace } from "@/components/staff/cases-workspace";

export const dynamic = "force-dynamic";

export default function AdminCasesPage() {
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/cases"
      title="Cases"
      description="Reply to customers, add internal notes, move cases between queues and resolve them. Customer contact details stay masked."
    >
      <Suspense>
        <CasesWorkspace />
      </Suspense>
    </GatedPortalPage>
  );
}
