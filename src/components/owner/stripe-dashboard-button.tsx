"use client";

import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Opens a one-time Stripe Express dashboard login (POST /api/owner/connect/dashboard-link). */
export function StripeDashboardButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/owner/connect/dashboard-link", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { url?: string; message?: string };
      if (res.ok && body.url) {
        window.location.assign(body.url);
        return;
      }
      setError(body.message ?? "We couldn't open your Stripe dashboard. Try again.");
    } catch {
      setError("We couldn't open your Stripe dashboard. Try again.");
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="secondary" size="sm" onClick={open} disabled={busy}>
        <ExternalLink aria-hidden="true" className="size-4" />
        Open Stripe dashboard
      </Button>
      {error ? (
        <p role="alert" className="text-body-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}
