"use client";

import { AdminTime } from "@/components/ui/local-time";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Select } from "@/components/ui/select";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type Review = {
  id: string;
  bookingCode: string | null;
  listingTitle: string | null;
  authorName: string;
  subjectName: string;
  subjectRole: string;
  rating: number;
  body: string | null;
  createdAt: string;
  hidden: boolean;
  reports: number;
  flags: string[];
};

const REVIEW_FILTERS = [
  { value: "all", label: "All reviews" },
  { value: "reported", label: "Reported" },
  { value: "flagged", label: "Flagged" },
  { value: "hidden", label: "Hidden" },
] as const;

const REVIEW_REASONS: ReasonOption[] = [
  { value: "contact_details", label: "Contact details in text" },
  { value: "self_review", label: "Self-review" },
  { value: "spam", label: "Spam" },
  { value: "abusive", label: "Abusive content" },
  { value: "off_topic", label: "Off topic" },
  { value: "other", label: "Other" },
];

function humanize(value: string | null | undefined) {
  return value ? value.replaceAll("_", " ") : "—";
}

const formatWhen = (value: string | null | undefined) => <AdminTime iso={value} />;

type CallbackTicket = {
  id: string;
  publicCode: string;
  topic: string;
  customerName: string | null;
  start: string;
  end: string;
  overdue: boolean;
};

/** Open call backs with a logged number reveal. Opening one goes to its case. */
export function CallbackQueue({ onSelect }: { onSelect?: (id: string) => void }) {
  const router = useRouter();
  const open = onSelect ?? ((id: string) => router.push(`/support/cases?case=${id}`));
  const queue = useStaffData<{ items: CallbackTicket[] }>("staff_callback_queue");
  const reveal = useStaffAction<{ phone: string }>("staff_callback_reveal");
  const action = useStaffAction("staff_callback_action");
  const [revealId, setRevealId] = useState<string | null>(null);
  const [phone, setPhone] = useState<{ id: string; value: string } | null>(null);

  async function mark(id: string, outcome: "called" | "no_answer" | "cancelled") {
    const result = await action.run({ p_ticket: id, p_action: outcome });
    if (!result) return;
    setPhone(null);
    toast.success("Callback updated.");
    await queue.refresh();
  }

  return (
    <section aria-labelledby="callback-queue-heading" className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 id="callback-queue-heading" className="text-title-lg">Callbacks</h2>
      {queue.error || reveal.error || action.error ? <Banner tone="error" title={queue.error ?? reveal.error ?? action.error ?? ""} /> : null}
      {queue.loading ? <p>Loading callbacks…</p> : null}
      {!queue.loading && !queue.data?.items.length ? <p>No open callbacks.</p> : null}
      {queue.data?.items.map((item) => (
        <div key={item.id} className="space-y-2 rounded-md border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="link" onClick={() => open(item.id)}>{item.publicCode} · {item.topic}</Button>
            {item.overdue ? <Badge className="bg-destructive-foreground text-white">Overdue</Badge> : null}
          </div>
          <p>{item.customerName ?? "Customer"} · {formatWhen(item.start)} – {formatWhen(item.end)}</p>
          {phone?.id === item.id ? <p>Phone: <a className="text-primary underline" href={`tel:${phone.value}`}>{phone.value}</a></p> : (
            <Button variant="secondary" size="sm" onClick={() => setRevealId(item.id)}>Reveal number</Button>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => void mark(item.id, "called")}>Called</Button>
            <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => void mark(item.id, "no_answer")}>No answer</Button>
            <Button variant="secondary" size="sm" disabled={action.pending} onClick={() => void mark(item.id, "cancelled")}>Cancel</Button>
          </div>
        </div>
      ))}
      <ReasonCodeDialog
        open={Boolean(revealId)}
        title="Reveal callback number"
        options={[{ value: "callback", label: "Calling the customer" }]}
        onCancel={() => setRevealId(null)}
        onConfirm={({ code, note }) => {
          if (!revealId) return;
          const id = revealId;
          setRevealId(null);
          void reveal.run({ p_ticket: id, p_reason: note, p_code: code }).then((result) => {
            if (result) setPhone({ id, value: result.phone });
          });
        }}
      />
    </section>
  );
}

/** Admin reviews workspace: moderation of reviews, reports and automatic flags. */
export function ReviewsView() {
  const [filter, setFilter] = useState<string>("all");
  const [selected, setSelected] = useState<Review | null>(null);
  const [reasonFor, setReasonFor] = useState<"hide" | "keep" | "dismiss_report" | null>(null);
  const { data, loading, error, refresh } = useStaffData<{ items: Review[] }>("staff_reviews", {
    p_filter: filter,
  });
  const act = useStaffAction("staff_review_action");
  const rows = data?.items ?? [];

  async function actOn(note: string, code: string) {
    if (!selected || !reasonFor) return;
    const result = await act.run({
      p_review: selected.id,
      p_action: reasonFor,
      p_reason: note,
      p_code: code,
    });
    if (!result) return;
    toast.success(
      reasonFor === "hide"
        ? "Review hidden and removed from the average."
        : reasonFor === "keep"
          ? "Review kept."
          : "Reports dismissed.",
    );
    setReasonFor(null);
    await refresh();
    setSelected(null);
  }

  const columns: DataTableColumn<Review>[] = [
    {
      key: "review",
      header: "Review",
      cell: (row) => (
        <span>
          <span className="font-medium text-foreground">{row.listingTitle ?? "Listing removed"}</span>
          <span className="block text-body-sm text-muted-foreground">{row.bookingCode ?? "—"}</span>
        </span>
      ),
      sortValue: (row) => row.listingTitle ?? "",
    },
    {
      key: "author",
      header: "Author",
      cell: (row) => row.authorName,
      sortValue: (row) => row.authorName,
    },
    {
      key: "subject",
      header: "About",
      cell: (row) => `${row.subjectName} (${humanize(row.subjectRole)})`,
      sortValue: (row) => row.subjectName,
    },
    {
      key: "rating",
      header: "Rating",
      cell: (row) => `${row.rating}/5`,
      numeric: true,
      sortValue: (row) => row.rating,
    },
    {
      key: "reports",
      header: "Reports",
      cell: (row) => (row.reports ? <Badge variant="secondary">{row.reports}</Badge> : "—"),
      numeric: true,
      sortValue: (row) => row.reports,
    },
    {
      key: "flags",
      header: "Flags",
      cell: (row) =>
        row.flags.length ? (
          <span className="flex flex-wrap gap-1">
            {row.flags.map((flag) => (
              <Badge key={flag} variant="outline">
                {humanize(flag)}
              </Badge>
            ))}
          </span>
        ) : (
          "—"
        ),
      sortValue: (row) => row.flags.join(" "),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.hidden ? "Hidden" : "Visible"}</Badge>,
      sortValue: (row) => (row.hidden ? "hidden" : "visible"),
    },
    {
      key: "created",
      header: "Created",
      cell: (row) => formatWhen(row.createdAt),
      sortValue: (row) => row.createdAt,
    },
  ];

  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 text-label-md text-foreground">
        View
        <Select
          options={REVIEW_FILTERS}
          value={filter}
          onValueChange={(value) => {
            setFilter(value);
            setSelected(null);
          }}
          aria-label="Filter reviews"
          className="max-w-56"
        />
      </label>
      {act.error ? <Banner tone="error" title={act.error} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) =>
          `${row.bookingCode ?? ""} ${row.listingTitle ?? ""} ${row.authorName} ${row.subjectName} ${row.flags.join(" ")}`
        }
        searchPlaceholder="Search reviews, bookings or people"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={(row) => setSelected(row)}
        emptyTitle="No reviews"
        emptyDescription="Reviews, reports and automatic flags appear here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected ? `${selected.bookingCode ?? selected.id} · ${selected.listingTitle ?? "Review"}` : ""}
        subtitle={
          selected
            ? `${selected.authorName} about ${selected.subjectName} (${humanize(selected.subjectRole)})`
            : undefined
        }
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="destructive" size="sm" onClick={() => setReasonFor("hide")}>
                Hide review
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setReasonFor("keep")}>
                Keep review
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!selected.reports}
                onClick={() => setReasonFor("dismiss_report")}
              >
                Dismiss reports
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="text-body-sm text-muted-foreground">Rating</dt>
                <dd>{selected.rating}/5</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Booking</dt>
                <dd>{selected.bookingCode ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Reports</dt>
                <dd className="tabular-nums">{selected.reports}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Status</dt>
                <dd>{selected.hidden ? "Hidden" : "Visible"}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-body-sm text-muted-foreground">Automatic flags</dt>
                <dd className="flex flex-wrap gap-1">
                  {selected.flags.length ? (
                    selected.flags.map((flag) => (
                      <Badge key={flag} variant="outline">
                        {humanize(flag)}
                      </Badge>
                    ))
                  ) : (
                    "None"
                  )}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-body-sm text-muted-foreground">Review</dt>
                <dd className="whitespace-pre-wrap">{selected.body ?? "—"}</dd>
              </div>
            </dl>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Hiding a review removes it from the public average. Every moderation action is recorded in the
              audit log.
            </p>
          </div>
        ) : null}
      </DetailPanel>

      <ReasonCodeDialog
        open={reasonFor !== null}
        title={
          reasonFor === "hide"
            ? "Hide review"
            : reasonFor === "keep"
              ? "Keep review"
              : "Dismiss reports"
        }
        description="The reason and code are written to the audit log with your staff account."
        confirmLabel={
          reasonFor === "hide" ? "Hide review" : reasonFor === "keep" ? "Keep review" : "Dismiss reports"
        }
        options={REVIEW_REASONS}
        onCancel={() => setReasonFor(null)}
        onConfirm={({ code, note }) => void actOn(note, code)}
      />
    </div>
  );
}
