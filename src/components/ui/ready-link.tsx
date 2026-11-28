"use client";

import Link from "next/link";
import { useHydrated } from "@/lib/hooks/use-hydrated";

/** next/link that sets data-ready="true" once hydrated, so e2e waits before clicking. */
export function ReadyLink(props: React.ComponentProps<typeof Link>) {
  const ready = useHydrated();
  return <Link {...props} data-ready={ready ? "true" : undefined} />;
}
