import { CircleCheck, CircleDot, Clock, MessageSquare } from "lucide-react";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import { REQUEST_KIND, REQUEST_STATUS, type SupportRequest } from "@/lib/help/requests";

const ICON = { open: CircleDot, waiting: Clock, resolved: CircleCheck, closed: CircleCheck } as const;

/** "Your requests": the signed-in customer's support requests, newest first. */
export function YourRequests({ requests }: { requests: SupportRequest[] }) {
  return (
    <section aria-labelledby="requests-h" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" data-testid="your-requests">
      <h2 id="requests-h" className="text-title-lg text-foreground">Your requests</h2>
      {requests.length === 0 ? (
        <p className="text-body-md text-muted-foreground">No requests yet. Ask a question or send a request below.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {requests.map((r) => {
            const st = REQUEST_STATUS[r.status];
            return (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-title-md text-foreground">
                    <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{r.topic}</span>
                  </p>
                  <p className="text-body-sm text-muted-foreground">
                    {r.publicCode ? `${r.publicCode} · ` : ""}
                    {REQUEST_KIND[r.kind]} · <LocalTime iso={r.createdAt} variant="date" prefix="opened " />
                  </p>
                </div>
                <StatusPill tone={st.tone} icon={ICON[r.status]}>{st.label}</StatusPill>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-body-sm text-muted-foreground">We reply by email.</p>
    </section>
  );
}
