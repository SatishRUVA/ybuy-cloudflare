import type { Metadata } from "next";
import { StaffSignInForm } from "@/components/portal/staff-sign-in-form";

export const metadata: Metadata = { title: "Super Admin sign in" };

const DEMO_SUPER_ADMIN_EMAIL = "superadmin@demo.test";

export default async function ControlSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  return (
    <StaffSignInForm
      portal="control"
      demoEmail={DEMO_SUPER_ADMIN_EMAIL}
      next={next}
    />
  );
}
