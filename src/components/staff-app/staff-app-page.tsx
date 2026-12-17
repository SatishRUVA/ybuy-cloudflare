import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { loadStaffApp } from "@/lib/auth/staff-app";
import { APP_LABEL, APP_NAME, type StaffAppId } from "@/lib/staff/apps";
import { StaffPageHeader, StaffShell } from "./staff-shell";
import { SwitchRoleButton } from "./switch-role-button";

/**
 * Server gate and frame for every staff app page (F1). Signed-out visitors go to this app's
 * sign-in; staff of another role are pointed to their own app.
 */
export async function StaffAppPage({
  app,
  path,
  title,
  sub,
  actions,
  children,
}: {
  app: StaffAppId;
  path: string;
  /** Leave out when the page draws its own header (e.g. the case list, which changes with filters). */
  title?: string;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const access = await loadStaffApp(app);
  if (access.status === "sign_in") redirect(`/${app}/sign-in?next=${encodeURIComponent(path)}`);
  if (access.status === "message") {
    const copy = {
      mfa: { t: "Authenticator code needed", d: "Finish signing in with your authenticator app to open this app." },
      no_access: { t: "No access", d: `${APP_NAME[app]} is for ${APP_LABEL[app]}s. Your account uses a different staff app.` },
      error: { t: "Something went wrong", d: "This page couldn't check your access. Try again in a moment." },
    }[access.kind];
    return (
      <div data-staff-app={app} className="grid min-h-dvh place-items-center bg-background px-4">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-card">
          <h1 className="text-title-lg text-foreground">{copy.t}</h1>
          <p className="mt-2 text-body-md text-muted-foreground">{copy.d}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {access.kind === "no_access" && access.canSwitch ? <SwitchRoleButton app={app} /> : null}
            {access.kind === "no_access" && access.ownApp && !access.canSwitch ? (
              <Link href={`/${access.ownApp}`} className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-label-lg text-primary-foreground">
                Go to {APP_NAME[access.ownApp]}
              </Link>
            ) : null}
            <Link href={`/${app}/sign-in?next=${encodeURIComponent(path)}`} className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-label-lg">
              {access.kind === "mfa" ? "Continue sign in" : "Sign in with another account"}
            </Link>
          </div>
        </div>
      </div>
    );
  }
  return (
    <Suspense>
      <StaffShell app={app}>
        {title ? <StaffPageHeader title={title} sub={sub} actions={actions} /> : null}
        {children}
      </StaffShell>
    </Suspense>
  );
}
