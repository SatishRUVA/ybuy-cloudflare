"use client";

import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";

async function post(path: string): Promise<{ url?: string; message?: string }> {
  const res = await fetch(path, { method: "POST" });
  const body = (await res.json().catch(() => ({}))) as { url?: string; message?: string };
  if (!res.ok) throw new Error(body.message ?? "We couldn't open payout setup. Try again.");
  return body;
}

/** Creates the Express account (idempotent) and opens Stripe's onboarding page. */
export function PayoutSetupButton({
  label,
  variant = "primary",
  compact = false,
  className,
}: {
  label: string;
  variant?: "primary" | "secondary";
  /** Just the button (the card around it explains payouts). */
  compact?: boolean;
  className?: string;
}) {
  const start = useMutation({
    mutationFn: async () => {
      await post("/api/owner/connect/account");
      const { url } = await post("/api/owner/connect/link");
      if (!url) throw new Error("We couldn't open payout setup. Try again.");
      window.location.assign(url);
    },
  });
  return (
    <div className="flex flex-col gap-2">
      {compact ? null : (
        <p className="text-body-md text-muted-foreground">
          To get paid we verify your identity with Stripe. It takes about 3 minutes, and we have already
          filled in what we know.
        </p>
      )}
      <Button variant={variant} loading={start.isPending} onClick={() => start.mutate()} className={className}>
        {label}
      </Button>
      {start.isError ? (
        <p role="alert" className="text-body-md text-destructive-foreground">
          {start.error.message}
        </p>
      ) : null}
    </div>
  );
}
