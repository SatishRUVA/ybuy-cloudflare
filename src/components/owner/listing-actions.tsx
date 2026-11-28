"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { Button } from "@/components/ui/button";
import { errorMessage, type WizardData } from "@/lib/api/schemas/owner-listing";

type Action = "pause" | "resume" | "archive" | "delete";

const REQUESTS: Record<Action, { url: (id: string) => string; method: string; body?: object }> = {
  pause: { url: (id) => `/api/owner/listings/${id}/pause`, method: "POST", body: { paused: true } },
  resume: { url: (id) => `/api/owner/listings/${id}/pause`, method: "POST", body: { paused: false } },
  archive: { url: (id) => `/api/owner/listings/${id}/archive`, method: "POST" },
  delete: { url: (id) => `/api/owner/listings/${id}`, method: "DELETE" },
};

/**
 * Owner listing menu (screen 07 manage area): pause / resume, archive, delete draft. The server
 * decides what is allowed; a refusal's reason is shown here and the archive button explains the
 * block up front when the lock facts already say so.
 */
export function ListingActions({ data }: { data: WizardData }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<Action | null>(null);
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDraft = data.status === "draft";
  const live = data.status === "published" || data.status === "paused";
  const archiveBlock = data.locks.archiveBlockedBy ?? null;
  if (!isDraft && !live && data.status !== "pending_review") return null;

  async function run(action: Action) {
    const req = REQUESTS[action];
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(req.url(data.id), {
        method: req.method,
        headers: req.body ? { "content-type": "application/json" } : undefined,
        body: req.body ? JSON.stringify(req.body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setError(json.message ?? errorMessage(json.error));
        setConfirm(null);
        return;
      }
      if (action === "delete" || action === "archive") router.push("/owner");
      else router.refresh();
      setConfirm(null);
    } catch {
      setError("Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const button = (action: Action, label: string, tone: "secondary" | "destructive" = "secondary") =>
    confirm === action ? (
      <div key={action} className="flex flex-wrap items-center gap-2">
        <Button type="button" variant={tone === "destructive" ? "destructive" : "primary"} disabled={busy} onClick={() => void run(action)}>
          Confirm {label.toLowerCase()}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
          Keep listing
        </Button>
      </div>
    ) : (
      <Button
        key={action}
        type="button"
        variant="secondary"
        data-ready={ready ? "true" : undefined}
        disabled={busy || (action === "archive" && archiveBlock !== null)}
        onClick={() => {
          setError(null);
          setConfirm(action);
        }}
      >
        {label}
      </Button>
    );

  return (
    <section aria-labelledby="manage-title" className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h2 id="manage-title" className="text-title-md text-foreground">
        Manage listing
      </h2>
      {data.status === "paused" ? (
        <p className="text-body-md text-muted-foreground">
          This listing is paused. Renters can&apos;t book or bid; existing bookings continue.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {data.status === "published" ? button("pause", "Pause listing") : null}
        {data.status === "paused" ? button("resume", "Resume listing") : null}
        {live || data.status === "pending_review" ? button("archive", "Archive listing") : null}
        {isDraft ? button("delete", "Delete draft", "destructive") : null}
      </div>
      {archiveBlock && !isDraft ? (
        <p className="text-body-md text-muted-foreground">{errorMessage(archiveBlock)}</p>
      ) : null}
      {error ? <Banner tone="error" title={error} /> : null}
    </section>
  );
}
