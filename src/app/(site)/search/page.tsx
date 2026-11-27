import type { Metadata } from "next";
import { Suspense } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { ResultsSkeleton } from "@/components/search/results-skeleton";
import { SearchView } from "@/components/search/search-view";

export const metadata: Metadata = {
  title: "Search rentals",
  description: "Find items to rent from neighbours near you.",
};

// Static shell; filters are read from the URL in the browser, so the page is cached at the edge
// and costs no Worker CPU per search. Results come from /api/search.
export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <PageContainer className="py-6">
          <ResultsSkeleton />
        </PageContainer>
      }
    >
      <SearchView />
    </Suspense>
  );
}
