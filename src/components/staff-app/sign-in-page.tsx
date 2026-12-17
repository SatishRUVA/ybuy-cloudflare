import { StaffSignInForm } from "@/components/portal/staff-sign-in-form";
import type { StaffAppId } from "@/lib/staff/apps";

/** Demo account emails shown on each sign-in (not secrets). Set per environment; local defaults below. */
const DEMO_EMAIL: Record<StaffAppId, string> = {
  support: process.env.DEMO_AGENT_EMAIL ?? "agent@demo.test",
  supervisor: process.env.DEMO_SUPERVISOR_EMAIL ?? "supervisor@demo.test",
  admin: process.env.DEMO_ADMIN_EMAIL ?? "superadmin@demo.test",
};

export async function StaffAppSignIn({
  app,
  searchParams,
}: {
  app: StaffAppId;
  searchParams: Promise<{ next?: string; flow?: string; token_hash?: string; type?: string }>;
}) {
  const { next, flow, token_hash: tokenHash, type } = await searchParams;
  return (
    <StaffSignInForm portal={app} demoEmail={DEMO_EMAIL[app]} next={next} resumeFromLink={flow === "staff"}
      tokenHash={type === "email" ? tokenHash : undefined} />
  );
}
