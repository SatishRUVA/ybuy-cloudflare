import { PackageX } from "lucide-react";
import Link from "next/link";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/** Unknown, unpublished or removed listing. */
export default function ListingNotFound() {
  return (
    <PageContainer className="py-10">
      <EmptyState
        icon={PackageX}
        title="This listing isn't available"
        description="It may have been paused or removed by the owner."
        action={
          <Button asChild>
            <Link href="/search">Find similar items</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}
