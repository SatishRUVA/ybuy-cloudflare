import { PageContainer } from "@/components/layout/page-container";
import { Skeleton } from "@/components/ui/skeleton";

/** Listing page skeleton: gallery, title, tabs and booking card placeholders. */
export default function ListingLoading() {
  return (
    <PageContainer className="py-6 lg:py-8">
      <div aria-busy="true" className="grid gap-8 lg:grid-cols-3">
        <p role="status" className="sr-only">
          Loading listing
        </p>
        <div className="flex flex-col gap-6 lg:col-span-2">
          <Skeleton className="aspect-4/3 w-full rounded-lg lg:aspect-16/10" />
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-20 w-full rounded-lg" />
          <Skeleton className="h-40 w-full" />
        </div>
        <Skeleton className="h-96 w-full rounded-lg" />
      </div>
    </PageContainer>
  );
}
