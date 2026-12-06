import type { Metadata } from "next";
import { StaffSignInForm } from "@/components/portal/staff-sign-in-form";

export const metadata: Metadata = { title: "Super Admin sign in" };

const DEMO_SUPER_ADMIN_EMAIL = "superadmin@demo.test";

export default async function ControlSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; flow?: string; token_hash?: string; type?: string }>;
}) {
  const { next, flow, token_hash: tokenHash, type } = await searchParams;
  return (
    <StaffSignInForm
      portal="control"
      demoEmail={DEMO_SUPER_ADMIN_EMAIL}
      next={next}
      resumeFromLink={flow === "staff"}
      tokenHash={type === "email" ? tokenHash : undefined}
    />
  );
}
