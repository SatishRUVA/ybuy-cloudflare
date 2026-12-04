import type { Metadata } from "next";
import { StaffSignInForm } from "@/components/portal/staff-sign-in-form";

export const metadata: Metadata = { title: "Admin sign in" };

const DEMO_ADMIN_EMAIL = "admin@demo.test";

export default async function AdminSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  return <StaffSignInForm portal="admin" demoEmail={DEMO_ADMIN_EMAIL} next={next} />;
}
