"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { signInUrl } from "@/lib/auth/redirect";
import { useViewer } from "@/lib/queries/use-viewer";
import { ReportButton } from "./report-button";

export function ListingReport({ listingId, ownerId }: { listingId: string; ownerId: string | null }) {
  const viewer = useViewer();
  if (viewer.isLoading) return null;
  if (viewer.isError) return <p role="alert">Couldn&apos;t load report options. Reload to try again.</p>;
  if (viewer.data?.status !== "signed-in") {
    return <Button asChild variant="secondary"><Link href={signInUrl(`/listings/${listingId}`)}>Sign in to report</Link></Button>;
  }
  if (viewer.data.user.id === ownerId) return null;
  return <ReportButton targetType="listing" targetId={listingId} label="Report listing" />;
}
