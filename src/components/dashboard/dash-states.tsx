"use client";

import { useEffect } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";

/** Route-level loading placeholder for the dashboards and booking detail. */
export function DashLoading({ label }: { label: string }) {
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <div aria-busy="true" className="flex flex-col gap-4">
        <p role="status" className="sr-only">
          {label}
        </p>
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-11 w-full" />
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-32 w-full rounded-lg" />
        ))}
      </div>
    </PageContainer>
  );
}

/** Route-level error boundary body: the server read failed. */
export function DashError({
  title,
  error,
  reset,
}: {
  title: string;
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[dashboard] render failed", error.digest ?? error.message);
  }, [error]);
  return (
    <PageContainer className="py-10">
      <ErrorState title={title} description="Check your connection and try again." onRetry={reset} />
    </PageContainer>
  );
}
