"use client";

import { AdminTime } from "@/components/ui/local-time";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/search/format";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type Dispute = {
  id: string;
  publicCode: string;
  bookingId: string;
  bookingCode: string | null;
  listingTitle: string | null;
  subject: string;
  stage: string;
  side: string;
  requestedCents: number | null;
  respondBy: string | null;
  openedBy: string;
  openedByName: string | null;
  emailMasked: string | null;
  assignee: string | null;
  decision: string | null;
  decisionCents: number | null;
  createdAt: string;
};

const STAGES: ReasonOption[] = [
  { value: "all", label: "All stages" },
  { value: "open", label: "Open" },
  { value: "waiting_for_other", label: "Waiting for other party" },
  { value: "waiting_for_customer", label: "Waiting for customer" },
  { value: "under_review", label: "Under review" },
  { value: "resolved", label: "Resolved" },
];

const DECISIONS = [
  { value: "refund_renter", label: "Refund renter" },
  { value: "charge_renter", label: "Charge renter" },
  { value: "split", label: "Split" },
  { value: "no_change", label: "No change" },
] as const;

const CANCEL_REASONS: ReasonOption[] = [
  { value: "not_as_described", label: "Not as described" },
  { value: "damage", label: "Damage" },
  { value: "payment", label: "Payment problem" },
  { value: "handoff", label: "Handoff problem" },
  { value: "other", label: "Other" },
];

/** Admin disputes workspace: list, inspect and act on customer cases. */
export function DisputesView() {
  const [stage, setStage] = useState("all");
  const [selected, setSelected] = useState<Dispute | null>(null);
  const [reasonFor, setReasonFor] = useState<"request" | "close" | null>(null);
  const [decisionOpen, setDecisionOpen] = useState(false);
  const [decision, setDecision] = useState<string>("refund_renter");
  const [decisionCents, setDecisionCents] = useState("");
  const [decisionCode, setDecisionCode] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const { data, loading, error, refresh } = useStaffData<{ items: Dispute[] }>("staff_disputes", {
    p_stage: stage,
  });
  const me = useStaffData<{ userId: string }>("staff_me");
  const act = useStaffAction("staff_dispute_act");
  const rows = data?.items ?? [];

  async function actOn(action: string, note: string, code: string, extra: Record<string, unknown> = {}) {
    if (!selected) return;
    const result = await act.run({
      p_dispute: selected.id,
      p_action: action,
      p_note: `${code ? `${code}: ` : ""}${note}`,
      ...extra,
    });
    if (!result) return;
    toast.success(
      action === "request_response"
        ? "The customer was asked for a response."
        : action === "decide" && (result as { needsApproval?: boolean }).needsApproval
          ? "Decision sent to Approvals."
          : "Case updated.",
    );
    setReasonFor(null);
    setDecisionOpen(false);
    await refresh();
    setSelected(null);
  }

  const columns: DataTableColumn<Dispute>[] = [
    {
      key: "reference",
      header: "Case",
      cell: (row) => <span className="font-medium text-foreground">{row.publicCode}</span>,
      sortValue: (row) => row.publicCode,
    },
    {
      key: "subject",
      header: "Subject",
      cell: (row) => (
        <span>
          <span className="block truncate">{row.subject}</span>
          <span className="block text-body-sm text-muted-foreground">{row.listingTitle ?? "Listing removed"}</span>
        </span>
      ),
      sortValue: (row) => row.subject,
    },
    {
      key: "booking",
      header: "Booking",
      cell: (row) => row.bookingCode ?? "—",
      sortValue: (row) => row.bookingCode ?? "",
    },
    {
      key: "stage",
      header: "Stage",
      cell: (row) => <Badge variant="secondary">{row.stage.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.stage,
    },
    {
      key: "requested",
      header: "Requested",
      cell: (row) => (row.requestedCents === null ? "—" : formatCents(row.requestedCents)),
      numeric: true,
      sortValue: (row) => row.requestedCents ?? 0,
    },
    {
      key: "opened",
      header: "Opened",
      cell: (row) => (row.respondBy ? <>Due <AdminTime iso={row.respondBy} variant="date" /></> : "—"),
      sortValue: (row) => row.createdAt,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-label-md text-foreground">
          Stage
          <Select
            options={STAGES}
            value={stage}
            onValueChange={(value) => {
              setStage(value);
              setSelected(null);
            }}
            aria-label="Filter disputes by stage"
            className="max-w-56"
          />
        </label>
      </div>
      {act.error ? <Banner tone="error" title={act.error} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) =>
          `${row.publicCode} ${row.subject} ${row.bookingCode ?? ""} ${row.openedByName ?? ""} ${row.emailMasked ?? ""}`
        }
        searchPlaceholder="Search cases, references or people"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No disputes"
        emptyDescription="Customer cases and staff-opened cases appear here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected ? `${selected.publicCode} · ${selected.subject}` : ""}
        subtitle={selected ? `Booking ${selected.bookingCode ?? "—"}` : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected && selected.stage !== "resolved" ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={act.pending || !me.data?.userId}
                onClick={() =>
                  void actOn("assign", "Assigned to me", "", { p_assignee: me.data?.userId })
                }
              >
                Assign to me
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setReasonFor("request")}>
                Ask for response
              </Button>
              <Button size="sm" onClick={() => setDecisionOpen(true)}>
                Decide
              </Button>
            </div>
          ) : selected ? (
            <Button variant="secondary" size="sm" onClick={() => setReasonFor("close")}>
              Reopen note
            </Button>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-body-sm text-muted-foreground">Stage</dt><dd>{selected.stage.replaceAll("_", " ")}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Side</dt><dd>{selected.side}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Opened by</dt><dd>{selected.openedByName ?? "Unknown"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Contact</dt><dd>{selected.emailMasked ?? "Hidden"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Requested</dt><dd>{selected.requestedCents === null ? "—" : formatCents(selected.requestedCents)}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Respond by</dt><dd><AdminTime iso={selected.respondBy} /></dd></div>
              {selected.decision ? (
                <div className="col-span-2">
                  <dt className="text-body-sm text-muted-foreground">Decision</dt>
                  <dd>{selected.decision.replaceAll("_", " ")} {selected.decisionCents !== null ? formatCents(selected.decisionCents) : ""}</dd>
                </div>
              ) : null}
            </dl>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Statements and evidence stay with the case. Contact details remain masked until a logged Reveal.
            </p>
          </div>
        ) : null}
      </DetailPanel>

      <ReasonCodeDialog
        open={reasonFor !== null}
        title={reasonFor === "request" ? "Ask the customer to respond" : "Close this case"}
        description="The reason is written to the case and the audit log."
        confirmLabel={reasonFor === "request" ? "Send request" : "Close case"}
        requireCode={false}
        options={CANCEL_REASONS}
        onCancel={() => setReasonFor(null)}
        onConfirm={({ note }) =>
          void actOn(reasonFor === "request" ? "request_response" : "close", note, "")
        }
      />

      <Dialog open={decisionOpen} onOpenChange={(open) => (!open ? setDecisionOpen(false) : undefined)}>
        <DialogContent
          title="Decide this case"
          description="Over your refund limit this becomes an approval request instead of resolving."
          footer={
            <>
              <Button variant="secondary" onClick={() => setDecisionOpen(false)}>Cancel</Button>
              <Button
                disabled={act.pending || !decisionCents.trim() || !decisionCode || !decisionNote.trim()}
                onClick={() =>
                  void actOn("decide", decisionNote.trim(), decisionCode, {
                    p_decision: decision,
                    p_decision_cents: Math.round(Number(decisionCents) * 100),
                  })
                }
              >
                Confirm decision
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <label className="grid gap-2 text-label-md">
              Outcome
              <Select options={DECISIONS} value={decision} onValueChange={setDecision} aria-label="Outcome" />
            </label>
            <label className="grid gap-2 text-label-md">
              Amount (USD)
              <Input
                type="number"
                min="0"
                step="0.01"
                value={decisionCents}
                onChange={(e) => setDecisionCents(e.target.value)}
                aria-label="Decision amount"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Reason code
              <Select
                options={CANCEL_REASONS}
                value={decisionCode}
                onValueChange={setDecisionCode}
                aria-label="Reason code"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Note
              <Textarea
                rows={3}
                value={decisionNote}
                onChange={(e) => setDecisionNote(e.target.value)}
                aria-label="Decision note"
              />
            </label>
            <p className="text-body-sm text-muted-foreground">
              Use “0” for no-change decisions. The full reason and audit trail are stored with the case.
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
