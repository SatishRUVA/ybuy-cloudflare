"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { errorMessage } from "@/lib/api/schemas/owner-listing";
import type { DashboardListingStatus } from "@/lib/dashboard/schema";

type Action = "pause" | "resume" | "archive" | "delete" | "reopen";

const REQUESTS: Record<Action, { url: (id: string) => string; method: string; body?: object }> = {
  pause: { url: (id) => `/api/owner/listings/${id}/pause`, method: "POST", body: { paused: true } },
  resume: { url: (id) => `/api/owner/listings/${id}/pause`, method: "POST", body: { paused: false } },
  archive: { url: (id) => `/api/owner/listings/${id}/archive`, method: "POST" },
  delete: { url: (id) => `/api/owner/listings/${id}`, method: "DELETE" },
  reopen: { url: (id) => `/api/owner/listings/${id}/reopen`, method: "POST" },
};

const LABEL: Record<Action, string> = {
  pause: "Pause",
  resume: "Resume",
  archive: "Archive",
  delete: "Delete draft",
  reopen: "Reopen",
};

/** Which actions a status offers; the server still decides and explains any refusal. */
function actionsFor(status: DashboardListingStatus): Action[] {
  if (status === "draft") return ["delete"];
  if (status === "published") return ["pause", "archive"];
  if (status === "paused") return ["resume", "archive"];
  if (status === "pending_review") return ["archive"];
  if (status === "closed") return ["reopen", "archive"];
  return [];
}

/** Pause, resume, archive and delete on a listing row, via the existing owner routes. */
export function OwnerRowActions({ id, title, status }: { id: string; title: string; status: DashboardListingStatus }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<Action | null>(null);
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actions = actionsFor(status);
  if (actions.length === 0) return null;

  async function run(action: Action) {
    const req = REQUESTS[action];
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(req.url(id), {
        method: req.method,
        headers: req.body ? { "content-type": "application/json" } : undefined,
        body: req.body ? JSON.stringify(req.body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) setError(json.message ?? errorMessage(json.error));
      else router.refresh();
    } catch {
      setError("Check your connection and try again.");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {actions.map((a) =>
          confirm === a ? (
            <span key={a} className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={a === "delete" ? "destructive" : "primary"}
                disabled={busy}
                loading={busy}
                onClick={() => void run(a)}
              >
                Confirm {LABEL[a].toLowerCase()}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                Keep
              </Button>
            </span>
          ) : (
            <Button
              key={a}
              size="sm"
              variant="secondary"
              data-ready={ready ? "true" : undefined}
              disabled={busy}
              aria-label={`${LABEL[a]} ${title}`}
              loading={a === "reopen" && busy}
              onClick={() => {
                setError(null);
                // Reopening is one tap: it only starts a new window and changes nothing else.
                if (a === "reopen") void run(a);
                else setConfirm(a);
              }}
            >
              {LABEL[a]}
            </Button>
          ),
        )}
      </div>
      {error ? <Banner tone="error" title={error} /> : null}
    </div>
  );
}
