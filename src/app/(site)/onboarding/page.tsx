import type { Metadata } from "next";
import { Suspense } from "react";
import { OnboardingView } from "@/components/onboarding/onboarding-view";
import { PageContainer } from "@/components/layout/page-container";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Complete your profile", robots: { index: false } };

/** Screen 00b. Protected by middleware (signed-in users only). */
export default function OnboardingPage() {
  return (
    <Suspense
      fallback={
        <PageContainer className="py-8">
          <Skeleton className="h-96 w-full rounded-xl" />
        </PageContainer>
      }
    >
      <OnboardingView />
    </Suspense>
  );
}
