"use client";

import { DashError } from "@/components/dashboard/dash-states";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <DashError title="We couldn't load your owner dashboard" error={error} reset={reset} />;
}
