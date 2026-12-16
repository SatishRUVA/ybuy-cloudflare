"use client";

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
import { AdminTime } from "@/components/ui/local-time";
import { formatCents } from "@/lib/search/format";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

const PAGE_LIMIT = 100;

type Transaction = {
  id: string;
  publicCode: string;
  kind: string;
  bookingCode: string | null;
  amountCents: number;
  status: string;
  stripeIdMasked: string | null;
  createdAt: string;
  party: string | null;
};

type Payout = {
  id: string;
  publicCode: string;
  ownerName: string | null;
  amountCents: number;
  status: string;
  failureReason: string | null;
  eligibleAt: string | null;
  stripeTransferIdMasked: string | null;
};

type Refund = {
  id: string;
  publicCode: string;
  bookingCode: string | null;
  amountCents: number;
  status: string;
  cardLast4: string | null;
  reason: string | null;
  createdAt: string;
  approvalRequestId?: string | null;
};

type Notice = {
  id: string;
  kind: string;
  recipient: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
};

type RefundRequestResult = {
  ok: true;
  allowed: boolean;
  needsApproval?: boolean;
  requestId?: string;
};

const PAYOUT_REASONS: ReasonOption[] = [
  { value: "bank_details", label: "Bank details need updating" },
  { value: "provider_timeout", label: "Provider timed out" },
  { value: "insufficient_funds", label: "Insufficient funds" },
  { value: "other", label: "Other" },
];

const REFUND_REASONS: ReasonOption[] = [
  { value: "customer_request", label: "Customer request" },
  { value: "not_as_described", label: "Not as described" },
  { value: "handoff_problem", label: "Handoff problem" },
  { value: "duplicate_charge", label: "Duplicate charge" },
  { value: "other", label: "Other" },
];

const date = (value: string | null | undefined) => <AdminTime iso={value} />;

/** Financial ledger view: read-only, with masked provider references. */
export function TransactionsView() {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Transaction | null>(null);
  const { data, loading, error, refresh } = useStaffData<{ items: Transaction[] }>(
    "staff_transactions",
    { p_query: query, p_limit: PAGE_LIMIT },
  );
  const notices = useStaffData<{ items: Notice[] }>("staff_notifications", { p_status: "all" });

  const columns: DataTableColumn<Transaction>[] = [
    {
      key: "reference",
      header: "Reference",
      cell: (row) => <span className="font-medium text-foreground">{row.publicCode}</span>,
      sortValue: (row) => row.publicCode,
    },
    {
      key: "kind",
      header: "Kind",
      cell: (row) => row.kind.replaceAll("_", " "),
      sortValue: (row) => row.kind,
    },
    {
      key: "booking",
      header: "Booking",
      cell: (row) => row.bookingCode ?? "—",
      sortValue: (row) => row.bookingCode ?? "",
    },
    {
      key: "amount",
      header: "Amount",
      cell: (row) => formatCents(row.amountCents),
      numeric: true,
      sortValue: (row) => row.amountCents,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.status,
    },
    {
      key: "stripe",
      header: "Stripe ID",
      cell: (row) => <span className="tabular-nums">{row.stripeIdMasked ?? "—"}</span>,
      sortValue: (row) => row.stripeIdMasked ?? "",
    },
    {
      key: "created",
      header: "Created",
      cell: (row) => date(row.createdAt),
      sortValue: (row) => row.createdAt,
    },
  ];

  const rows = data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-label-md text-foreground">
          Lookup
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Reference, booking or party"
            aria-label="Search transactions"
            className="max-w-80"
          />
        </label>
      </div>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.publicCode} ${row.bookingCode ?? ""} ${row.party ?? ""} ${row.stripeIdMasked ?? ""}`}
        searchPlaceholder="Search ledger rows"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No transactions"
        emptyDescription="Ledger movements appear here as they are recorded."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected ? selected.publicCode : ""}
        subtitle={selected ? selected.kind.replaceAll("_", " ") : undefined}
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-body-sm text-muted-foreground">Amount</dt><dd>{formatCents(selected.amountCents)}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Status</dt><dd>{selected.status.replaceAll("_", " ")}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Booking</dt><dd>{selected.bookingCode ?? "—"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Party</dt><dd>{selected.party ?? "—"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Stripe ID</dt><dd className="tabular-nums">{selected.stripeIdMasked ?? "—"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Created</dt><dd>{date(selected.createdAt)}</dd></div>
            </dl>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Stripe identifiers stay masked here. Ledger rows are never edited by staff.
            </p>
          </div>
        ) : null}
      </DetailPanel>

      <section aria-label="Delivery notifications" className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-md text-foreground">Notifications</h2>
        {notices.loading ? <p className="text-body-sm text-muted-foreground">Loading notifications…</p> : null}
        {notices.error ? <Banner tone="error" title={notices.error} /> : null}
        {!notices.loading && !notices.error && (notices.data?.items.length ?? 0) === 0 ? (
          <p className="text-body-sm text-muted-foreground">No delivery failures reported.</p>
        ) : null}
        <ul className="space-y-2">
          {(notices.data?.items ?? []).map((notice) => (
            <li key={notice.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-body-sm last:border-0 last:pb-0">
              <span>
                <span className="font-medium text-foreground">{notice.kind.replaceAll("_", " ")}</span>
                <span className="ml-2 text-muted-foreground">{notice.recipient}</span>
              </span>
              <span className="text-muted-foreground">
                {notice.status} · {notice.attempts} attempts · {date(notice.createdAt)}
              </span>
              {notice.lastError ? <span className="w-full text-destructive-foreground">{notice.lastError}</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** Owner transfers view; failed transfers can be scheduled again with a logged reason. */
export function PayoutsView() {
  const [selected, setSelected] = useState<Payout | null>(null);
  const [retryOpen, setRetryOpen] = useState(false);
  const { data, loading, error, refresh } = useStaffData<{ items: Payout[] }>("staff_payouts_portal", {
    p_status: "all",
  });
  const retry = useStaffAction<{ ok: true; status: "failed" }>("staff_payout_retry");

  async function retryPayout({ code, note }: { code: string; note: string }) {
    if (!selected) return;
    const result = await retry.run({
      p_transfer: selected.id,
      p_reason: note,
      p_code: code,
    });
    if (!result) return;
    toast.success("Payout retry scheduled.");
    setRetryOpen(false);
    await refresh();
    setSelected(null);
  }

  const columns: DataTableColumn<Payout>[] = [
    {
      key: "reference",
      header: "Reference",
      cell: (row) => <span className="font-medium text-foreground">{row.publicCode}</span>,
      sortValue: (row) => row.publicCode,
    },
    {
      key: "owner",
      header: "Owner",
      cell: (row) => row.ownerName ?? "—",
      sortValue: (row) => row.ownerName ?? "",
    },
    {
      key: "amount",
      header: "Amount",
      cell: (row) => formatCents(row.amountCents),
      numeric: true,
      sortValue: (row) => row.amountCents,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.status,
    },
    {
      key: "reason",
      header: "Failure reason",
      cell: (row) => row.failureReason ?? "—",
      sortValue: (row) => row.failureReason ?? "",
    },
    {
      key: "eligible",
      header: "Eligible",
      cell: (row) => date(row.eligibleAt),
      sortValue: (row) => row.eligibleAt ?? "",
    },
    {
      key: "stripe",
      header: "Transfer ID",
      cell: (row) => <span className="tabular-nums">{row.stripeTransferIdMasked ?? "—"}</span>,
      sortValue: (row) => row.stripeTransferIdMasked ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      {retry.error ? <Banner tone="error" title={retry.error} /> : null}
      <Banner
        tone="info"
        title="Transfers are sent by Stripe"
        description="Retrying schedules another transfer through the payments service. Staff cannot edit a transfer status or the ledger."
      />
      <DataTable
        rows={data?.items ?? []}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.publicCode} ${row.ownerName ?? ""} ${row.stripeTransferIdMasked ?? ""}`}
        searchPlaceholder="Search payouts or owners"
        filter={{ label: "Payout status", value: (row) => row.status }}
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No payouts"
        emptyDescription="Scheduled, held and failed owner transfers appear here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected ? selected.publicCode : ""}
        subtitle={selected ? selected.ownerName ?? "Owner" : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected && selected.status.toLowerCase().includes("fail") ? (
            <Button size="sm" disabled={retry.pending} onClick={() => setRetryOpen(true)}>
              Retry transfer
            </Button>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-body-sm text-muted-foreground">Amount</dt><dd>{formatCents(selected.amountCents)}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Status</dt><dd>{selected.status.replaceAll("_", " ")}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Eligible</dt><dd>{date(selected.eligibleAt)}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Transfer ID</dt><dd className="tabular-nums">{selected.stripeTransferIdMasked ?? "—"}</dd></div>
              <div className="col-span-2"><dt className="text-body-sm text-muted-foreground">Failure reason</dt><dd>{selected.failureReason ?? "—"}</dd></div>
            </dl>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              The transfer reference stays masked. A retry is scheduled, never marked as sent by hand.
            </p>
          </div>
        ) : null}
      </DetailPanel>

      <ReasonCodeDialog
        open={retryOpen}
        title="Retry this payout"
        description="The reason is written to the audit log before a new transfer is scheduled."
        confirmLabel="Retry payout"
        options={PAYOUT_REASONS}
        onCancel={() => setRetryOpen(false)}
        onConfirm={(reason) => void retryPayout(reason)}
      />
    </div>
  );
}

/** Refund requests and history. Provider execution happens in the Control approvals flow. */
export function RefundsView() {
  const [selected, setSelected] = useState<Refund | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [booking, setBooking] = useState("");
  const [amount, setAmount] = useState("");
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [approval, setApproval] = useState<string | null>(null);
  const { data, loading, error, refresh } = useStaffData<{ items: Refund[] }>("staff_refunds_portal", {
    p_status: "all",
  });
  const request = useStaffAction<RefundRequestResult>("staff_refund_request");

  async function requestRefund() {
    const result = await request.run({
      p_booking: booking.trim(),
      p_cents: Math.round(Number(amount) * 100),
      p_reason: `${code}: ${note.trim()}`,
    });
    if (!result) return;
    if (result.allowed === false || result.needsApproval || result.requestId) {
      setApproval(
        result.requestId
          ? `Over your limit: approval request ${result.requestId} was sent to a supervisor or an Admin.`
          : "Approval requested. The refund waits for a supervisor or an Admin.",
      );
      toast.success("Sent to Approvals.");
    } else {
      setApproval(null);
      toast.success("Refund request authorised.");
    }
    setRequestOpen(false);
    setBooking("");
    setAmount("");
    setCode("");
    setNote("");
    await refresh();
  }

  const columns: DataTableColumn<Refund>[] = [
    {
      key: "reference",
      header: "Reference",
      cell: (row) => <span className="font-medium text-foreground">{row.publicCode}</span>,
      sortValue: (row) => row.publicCode,
    },
    {
      key: "booking",
      header: "Booking",
      cell: (row) => row.bookingCode ?? "—",
      sortValue: (row) => row.bookingCode ?? "",
    },
    {
      key: "amount",
      header: "Amount",
      cell: (row) => formatCents(row.amountCents),
      numeric: true,
      sortValue: (row) => row.amountCents,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.status,
    },
    {
      key: "card",
      header: "Card",
      cell: (row) => <span className="tabular-nums">{row.cardLast4 ? `•••• ${row.cardLast4}` : "—"}</span>,
      sortValue: (row) => row.cardLast4 ?? "",
    },
    {
      key: "reason",
      header: "Reason",
      cell: (row) => row.reason ?? "—",
      sortValue: (row) => row.reason ?? "",
    },
    {
      key: "created",
      header: "Created",
      cell: (row) => date(row.createdAt),
      sortValue: (row) => row.createdAt,
    },
  ];

  return (
    <div className="space-y-4">
      <Banner
        tone="info"
        title="Stripe refunds run from Control"
        description="This screen requests and tracks refunds. Execution and provider results are recorded by the Control approvals flow; no refund is marked successful here."
      />
      {approval ? <Banner tone="warning" title={approval} description="No Stripe call or ledger change is made from this screen." /> : null}
      {request.error ? <Banner tone="error" title={request.error} /> : null}
      <div className="flex justify-end">
        <Button onClick={() => setRequestOpen(true)}>Request refund</Button>
      </div>
      <DataTable
        rows={data?.items ?? []}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.publicCode} ${row.bookingCode ?? ""} ${row.reason ?? ""}`}
        searchPlaceholder="Search refunds or bookings"
        filter={{ label: "Refund status", value: (row) => row.status }}
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No refunds"
        emptyDescription="Authorised, completed and approval-blocked refunds appear here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected ? selected.publicCode : ""}
        subtitle={selected ? `Booking ${selected.bookingCode ?? "—"}` : undefined}
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-body-sm text-muted-foreground">Amount</dt><dd>{formatCents(selected.amountCents)}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Status</dt><dd>{selected.status.replaceAll("_", " ")}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Card</dt><dd className="tabular-nums">{selected.cardLast4 ? `•••• ${selected.cardLast4}` : "—"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Created</dt><dd>{date(selected.createdAt)}</dd></div>
              <div className="col-span-2"><dt className="text-body-sm text-muted-foreground">Reason</dt><dd>{selected.reason ?? "—"}</dd></div>
              {selected.approvalRequestId ? (
                <div className="col-span-2">
                  <dt className="text-body-sm text-muted-foreground">Approval request</dt>
                  <dd className="break-all">{selected.approvalRequestId}</dd>
                </div>
              ) : null}
            </dl>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              The card number stays masked. Completed booking amounts and ledger rows are never edited.
            </p>
          </div>
        ) : null}
      </DetailPanel>

      <Dialog open={requestOpen} onOpenChange={(open) => (!open ? setRequestOpen(false) : undefined)}>
        <DialogContent
          title="Request a refund"
          description="The policy check runs in the database. Over the admin limit, the request goes to Control approvals."
          footer={
            <>
              <Button variant="secondary" onClick={() => setRequestOpen(false)}>Cancel</Button>
              <Button
                disabled={request.pending || !booking.trim() || !amount.trim() || !code || !note.trim()}
                onClick={() => void requestRefund()}
              >
                Send request
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <label className="grid gap-2 text-label-md">
              Booking ID
              <Input
                value={booking}
                onChange={(event) => setBooking(event.target.value)}
                placeholder="Booking UUID"
                aria-label="Booking ID"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Amount (USD)
              <Input
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                aria-label="Refund amount"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Reason code
              <Select
                options={REFUND_REASONS}
                value={code}
                onValueChange={setCode}
                aria-label="Reason code"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Note
              <Textarea
                rows={3}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                aria-label="Refund note"
              />
            </label>
            <p className="text-body-sm text-muted-foreground">
              The full reason and your staff account are recorded in the audit log.
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
