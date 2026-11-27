"use client";

import { useEffect } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { ErrorState } from "@/components/ui/error-state";

/** Listing failed to load (database or network). Errors are never cached by ISR. */
export default function ListingError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[listing] render failed", error.digest ?? error.message);
  }, [error]);
  return (
    <PageContainer className="py-10">
      <ErrorState
        title="We couldn't load this listing"
        description="Check your connection and try again."
        onRetry={reset}
      />
    </PageContainer>
  );
}
