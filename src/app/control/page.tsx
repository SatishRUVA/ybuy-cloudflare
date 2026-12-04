import { redirect } from "next/navigation";
import { staffSignInUrl } from "@/lib/auth/redirect";
import { PortalHome } from "@/components/portal/portal-home";
import { PortalMessage } from "@/components/portal/portal-message";
import { PortalShell } from "@/components/portal/portal-shell";
import { loadPortalPage } from "@/lib/auth/portal-page";

export const dynamic = "force-dynamic";

export default async function ControlPage() {
  const access = await loadPortalPage("control");
  if (access.status === "sign_in") redirect(staffSignInUrl("/control"));
  return (
    <PortalShell portal="control" session={access.status === "ready" ? access.session : null}>
      {access.status === "ready" ? (
        <PortalHome portal="control" session={access.session} />
      ) : (
        <PortalMessage kind={access.kind} />
      )}
    </PortalShell>
  );
}
