import type { Metadata } from "next";
import { StaffAppSignIn } from "@/components/staff-app/sign-in-page";

export const metadata: Metadata = { title: "Support supervisor sign in" };

export default function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; flow?: string; token_hash?: string; type?: string }>;
}) {
  return <StaffAppSignIn app="supervisor" searchParams={searchParams} />;
}
