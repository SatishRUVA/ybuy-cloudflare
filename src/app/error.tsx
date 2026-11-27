"use client";

import { PageContainer } from "@/components/layout/page-container";
import { ErrorState } from "@/components/ui/error-state";

export default function GlobalRouteError({ reset }: { error: Error; reset: () => void }) {
  return (
    <PageContainer className="py-10">
      <ErrorState
        title="This page didn't load"
        description="Something went wrong on our side. Try again in a moment."
        onRetry={reset}
      />
    </PageContainer>
  );
}
