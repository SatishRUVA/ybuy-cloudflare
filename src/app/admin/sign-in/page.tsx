import type { Metadata } from "next";
import { StaffSignInForm } from "@/components/portal/staff-sign-in-form";

export const metadata: Metadata = { title: "Support staff sign in" };

const DEMO_ADMIN_EMAIL = "admin@demo.test";

export default async function AdminSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; flow?: string; token_hash?: string; type?: string }>;
}) {
  const { next, flow, token_hash: tokenHash, type } = await searchParams;
  return <StaffSignInForm portal="admin" demoEmail={DEMO_ADMIN_EMAIL} next={next} resumeFromLink={flow === "staff"} tokenHash={type === "email" ? tokenHash : undefined} />;
}
