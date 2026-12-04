import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { staffSignInUrl } from "@/lib/auth/redirect";
import { loadPortalPage } from "@/lib/auth/portal-page";
import { PortalMessage } from "./portal-message";
import { PortalShell } from "./portal-shell";
import type { PortalId } from "./portal-nav";

type GatedPortalPageProps = {
  portal: PortalId;
  /** Path used as the sign-in `next` target. */
  path: string;
  title: string;
  description: string;
  actions?: ReactNode;
  children: ReactNode;
};

/** Shared server gate and page frame for every Admin/Control module. */
export async function GatedPortalPage({
  portal,
  path,
  title,
  description,
  actions,
  children,
}: GatedPortalPageProps) {
  const access = await loadPortalPage(portal);
  if (access.status === "sign_in") redirect(staffSignInUrl(path));
  return (
    <PortalShell portal={portal} session={access.status === "ready" ? access.session : null}>
      {access.status === "ready" ? (
        <div className="space-y-6">
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-3xl">
              <h1 className="text-display-sm text-foreground">{title}</h1>
              <p className="mt-2 text-body-md text-muted-foreground">{description}</p>
            </div>
            {actions}
          </header>
          {children}
        </div>
      ) : (
        <PortalMessage kind={access.kind} portal={portal} />
      )}
    </PortalShell>
  );
}
