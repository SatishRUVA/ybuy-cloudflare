import type { Metadata } from "next";
import { Suspense } from "react";
import { SignInCard } from "@/components/auth/sign-in-card";
import { SignInStory } from "@/components/auth/sign-in-story";
import { PageContainer } from "@/components/layout/page-container";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to YBuy with Google, Facebook or email.",
  robots: { index: false },
};

/** Screen 00. Static shell; the card reads ?next / ?error on the client. */
export default function SignInPage() {
  return (
    <PageContainer className="grid gap-8 py-6 md:py-10 lg:grid-cols-12 lg:items-center lg:gap-12 lg:py-16">
      <div className="lg:order-2 lg:col-span-5">
        <Suspense fallback={<Skeleton className="h-150 w-full rounded-xl" />}>
          <SignInCard />
        </Suspense>
      </div>
      <div className="lg:order-1 lg:col-span-7">
        <SignInStory />
      </div>
    </PageContainer>
  );
}
