"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { signInUrl } from "@/lib/auth/redirect";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { useViewer } from "@/lib/queries/use-viewer";
import { BlockButton } from "./block-button";
import { ReportButton } from "./report-button";

export function ProfileActions({ userId, name }: { userId: string; name: string }) {
  const viewer = useViewer();
  const hydrated = useHydrated();
  if (!hydrated || viewer.isLoading) return <p role="status">Loading actions...</p>;
  if (viewer.isError) return <p role="alert">Couldn&apos;t load account actions. Reload to try again.</p>;
  if (viewer.data?.status !== "signed-in") {
    return <Button asChild variant="secondary"><Link href={signInUrl(`/users/${userId}`)}>Sign in to report or block</Link></Button>;
  }
  if (viewer.data.user.id === userId) return null;
  return (
    <div className="flex flex-wrap gap-2">
      <ReportButton targetType="person" targetId={userId} label="Report person" />
      <BlockButton userId={userId} name={name} />
    </div>
  );
}
