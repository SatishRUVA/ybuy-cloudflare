"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type TicketSummary = {
  id: string;
  publicCode: string;
  subject: string;
  customerName: string | null;
  emailMasked: string | null;
  status: string;
  priority: string;
  tags: string[];
  assignee: string | null;
  waitingSince: string | null;
  createdAt: string;
};

type InboxMetrics = {
  open: number | string | null;
  overdue: number | string | null;
  avgFirstReplyMins: number | string | null;
  solvedFirstTime: number | string | null;
  satisfaction: number | string | null;
};

type TicketMessage = {
  id: string;
  at: string;
  author: string;
  channel: "email" | "in_app" | "internal";
  body: string;
};

type CustomerBooking = { id: string; publicCode: string; title: string | null; status: string };

type TicketCustomer = {
  id?: string | null;
  name: string;
  status: string | null;
  riskFlags: string[];
  recentBookings: CustomerBooking[];
  moneySummary: string | null;
  otherTickets: number | null;
  profileRoute?: string | null;
};

type SavedReply = { id: string; title: string; body: string };

type TicketRecord = {
  id: string;
  publicCode?: string;
  subject?: string;
  status?: string;
  priority?: string;
  tags?: string[];
  assignee?: string | null;
  customerId?: string | null;
};

type TicketDetail = {
  ticket: TicketRecord;
  messages: TicketMessage[];
  customer: TicketCustomer;
  savedReplies?: SavedReply[];
};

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

const INBOX_FILTERS = [
  { value: "all_open", label: "All open" },
  { value: "mine", label: "Mine" },
  { value: "unassigned", label: "Unassigned" },
  { value: "overdue", label: "Overdue" },
  { value: "high_priority", label: "High priority" },
  { value: "waiting", label: "Waiting on customer" },
  { value: "resolved", label: "Resolved" },
] as const;

const TAGS = [
  { value: "Booking", label: "Booking" },
  { value: "Payments", label: "Payments" },
  { value: "Payouts", label: "Payouts" },
  { value: "Bidding", label: "Bidding" },
  { value: "Handoff", label: "Handoff" },
  { value: "Account", label: "Account" },
  { value: "Safety", label: "Safety" },
  { value: "Bug", label: "Bug" },
] as const;

const CHANNELS = [
  { value: "email", label: "Email" },
  { value: "in_app", label: "In app" },
] as const;

const CAUSES: ReasonOption[] = [
  { value: "answered", label: "Answered" },
  { value: "changed_booking", label: "Changed a booking" },
  { value: "refunded", label: "Refunded" },
  { value: "fixed_account", label: "Fixed account" },
  { value: "passed_to_engineering", label: "Passed to engineering" },
];

const ESCALATION_REASONS: ReasonOption[] = [
  { value: "second_line", label: "Needs a Super Admin" },
  { value: "safety", label: "Safety concern" },
  { value: "payment", label: "Payment or payout problem" },
  { value: "other", label: "Other" },
];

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

function formatWhen(value: string | null | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
}

function formatCount(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

function formatDuration(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return "—";
  const minutes = Number(value);
  return Number.isFinite(minutes) ? `${minutes} min` : String(value);
}

function formatRate(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return `${Math.round(number > 0 && number <= 1 ? number * 100 : number)}%`;
}

function channelLabel(channel: TicketMessage["channel"]) {
  return channel === "internal" ? "Internal note" : channel === "email" ? "Email" : "In app";
}

type CallbackTicket = {
  id: string;
  publicCode: string;
  topic: string;
  customerName: string | null;
  start: string;
  end: string;
  overdue: boolean;
};

function CallbackQueue({ onSelect }: { onSelect: (id: string) => void }) {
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
            <Button variant="link" onClick={() => onSelect(item.id)}>{item.publicCode} · {item.topic}</Button>
            {item.overdue ? <Badge className="bg-destructive text-white">Overdue</Badge> : null}
          </div>
          <p>{item.customerName ?? "Customer"} · {formatWhen(item.start)} – {formatWhen(item.end)} UTC</p>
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

/** Admin support inbox: server-filtered queue, conversation and customer context. */
export function SupportInboxView() {
  const [filter, setFilter] = useState<string>("all_open");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { data, loading, error, refresh } = useStaffData<{
    items: TicketSummary[];
    metrics: InboxMetrics;
  }>("staff_support_inbox", { p_filter: filter });
  const me = useStaffData<{ userId?: string; role?: string }>("staff_me");

  const items = data?.items ?? [];
  const rows = items.filter((item) =>
    `${item.publicCode} ${item.subject} ${item.customerName ?? ""} ${item.emailMasked ?? ""} ${item.tags.join(" ")}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const metrics = data?.metrics;
  const metricCards = [
    { label: "Open", value: formatCount(metrics?.open) },
    { label: "Overdue", value: formatCount(metrics?.overdue) },
    { label: "Avg first reply", value: formatDuration(metrics?.avgFirstReplyMins) },
    { label: "Solved first time", value: formatRate(metrics?.solvedFirstTime) },
    { label: "Satisfaction", value: formatRate(metrics?.satisfaction) },
  ];

  return (
    <div className="space-y-4">
      {error ? <Banner tone="error" title={error} /> : null}
      <CallbackQueue onSelect={setSelectedId} />
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {metricCards.map((card) => (
          <div key={card.label} className="rounded-lg border border-border bg-card px-4 py-3">
            <dt className="text-label-md text-muted-foreground">{card.label}</dt>
            <dd className="text-title-lg text-foreground tabular-nums">{card.value}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-label-md text-foreground">
          View
          <Select
            options={INBOX_FILTERS}
            value={filter}
            onValueChange={(value) => {
              setFilter(value);
              setSelectedId(null);
            }}
            aria-label="Filter tickets"
            className="max-w-56"
          />
        </label>
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search tickets"
          aria-label="Search tickets"
          className="max-w-xs"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)_minmax(16rem,20rem)]">
        <section aria-label="Ticket list" className="space-y-2">
          {loading ? <p className="text-body-md text-muted-foreground">Loading tickets…</p> : null}
          {!loading && !rows.length ? (
            <p className="rounded-lg border border-border bg-card p-4 text-body-md text-muted-foreground">
              No tickets match this view.
            </p>
          ) : null}
          {rows.map((ticket) => (
            <button
              key={ticket.id}
              type="button"
              aria-current={ticket.id === selectedId ? "true" : undefined}
              onClick={() => setSelectedId(ticket.id)}
              className="w-full space-y-2 rounded-lg border border-border bg-card p-3 text-left hover:border-primary focus-visible:border-primary"
            >
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">{ticket.publicCode}</span>
                <Badge variant="secondary">{humanize(ticket.status)}</Badge>
              </span>
              <span className="block text-body-md text-foreground">{ticket.subject}</span>
              <span className="block text-body-sm text-muted-foreground">
                {ticket.customerName ?? ticket.emailMasked ?? "Unknown customer"}
              </span>
              <span className="flex flex-wrap gap-1">
                {ticket.tags.map((tag) => (
                  <Badge key={tag} variant="outline">
                    {tag}
                  </Badge>
                ))}
              </span>
              <span className="block text-body-sm text-muted-foreground">
                {ticket.waitingSince
                  ? `Waiting since ${formatWhen(ticket.waitingSince)}`
                  : `Opened ${formatWhen(ticket.createdAt)}`}
              </span>
            </button>
          ))}
        </section>

        {selected ? (
          <TicketConversation
            key={selected.id}
            summary={selected}
            canManageReplies={me.data?.role === "super_admin"}
            refreshInbox={refresh}
            onClear={() => setSelectedId(null)}
          />
        ) : (
          <>
            <section
              aria-label="Conversation"
              className="min-h-80 rounded-lg border border-border bg-card p-4 text-body-md text-muted-foreground"
            >
              Select a ticket to read the conversation.
            </section>
            <aside
              aria-label="Customer details"
              className="min-h-80 rounded-lg border border-border bg-card p-4 text-body-md text-muted-foreground"
            >
              Customer details appear here.
            </aside>
          </>
        )}
      </div>
    </div>
  );
}

type ConversationProps = {
  summary: TicketSummary;
  canManageReplies: boolean;
  refreshInbox: () => Promise<void>;
  onClear: () => void;
};

function TicketConversation({ summary, canManageReplies, refreshInbox, onClear }: ConversationProps) {
  const [composer, setComposer] = useState("");
  const [channel, setChannel] = useState<string>("email");
  const [savedReplyId, setSavedReplyId] = useState("");
  const [tagKey, setTagKey] = useState(0);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [replyEditorOpen, setReplyEditorOpen] = useState(false);
  const [replyTitle, setReplyTitle] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const detail = useStaffData<TicketDetail>("staff_ticket_detail", { p_ticket: summary.id });
  const saved = useStaffData<{ items: SavedReply[] }>("staff_saved_replies");
  const action = useStaffAction("staff_ticket_action");
  const upsert = useStaffAction<{ ok: true; id: string }>("staff_saved_reply_upsert");

  const ticket = detail.data?.ticket;
  const messages = detail.data?.messages ?? [];
  const customer = detail.data?.customer;
  const tags = ticket?.tags ?? summary.tags;
  const savedReplies = saved.data?.items ?? detail.data?.savedReplies ?? [];

  async function runAction(
    nextAction: string,
    payload: Record<string, unknown> = {},
    reason = "",
    code = "",
    success = "Ticket updated.",
  ) {
    const result = await action.run({
      p_ticket: summary.id,
      p_action: nextAction,
      p_reason: reason,
      p_code: code,
      p_payload: payload,
    });
    if (!result) return false;
    toast.success(success);
    await Promise.all([detail.refresh(), refreshInbox()]);
    return true;
  }

  async function sendComposer(nextAction: "reply" | "internal_note") {
    const body = composer.trim();
    if (!body || action.pending) return;
    const ok = await runAction(
      nextAction,
      { body, ...(nextAction === "reply" ? { channel } : {}) },
      "",
      "",
      nextAction === "reply" ? "Reply sent." : "Internal note added.",
    );
    if (ok) setComposer("");
  }

  async function saveReply() {
    if (!replyTitle.trim() || !replyBody.trim() || upsert.pending) return;
    const result = await upsert.run({ p_id: null, p_title: replyTitle.trim(), p_body: replyBody.trim() });
    if (!result) return;
    toast.success("Saved reply added.");
    setReplyTitle("");
    setReplyBody("");
    setReplyEditorOpen(false);
    await saved.refresh();
  }

  const profileRoute =
    customer?.profileRoute ??
    (customer?.id ? `/admin/customers/${customer.id}` : null) ??
    (ticket?.customerId ? `/admin/customers/${ticket.customerId}` : "#");

  return (
    <>
      <section aria-label="Conversation" className="space-y-4 rounded-lg border border-border bg-card p-4">
        <header className="space-y-3 border-b border-border pb-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-label-md text-muted-foreground">
                {ticket?.publicCode ?? summary.publicCode}
              </p>
              <h2 className="text-title-md text-foreground">
                {ticket?.subject ?? summary.subject}
              </h2>
            </div>
            <Button variant="ghost" size="sm" onClick={onClear} aria-label="Close ticket">
              Close
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{humanize(ticket?.status ?? summary.status)}</Badge>
            <Badge variant="outline">{humanize(ticket?.priority ?? summary.priority)} priority</Badge>
            {summary.assignee ? <Badge variant="outline">Assigned</Badge> : null}
            {tags.map((tag) => (
              <Badge key={tag} variant="outline">
                {tag}
              </Badge>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={action.pending}
              onClick={() => void runAction("assign", {}, "", "", "Assigned to you.")}
            >
              Assign to me
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setEscalateOpen(true)}>
              Escalate
            </Button>
            <Button size="sm" onClick={() => setResolveOpen(true)}>
              Resolve
            </Button>
          </div>
        </header>

        {action.error ? <Banner tone="error" title={action.error} /> : null}
        {detail.error ? <Banner tone="error" title={detail.error} /> : null}
        {saved.error ? <Banner tone="error" title={saved.error} /> : null}
        {upsert.error ? <Banner tone="error" title={upsert.error} /> : null}

        <div className="space-y-3" aria-label="Messages">
          {detail.loading ? <p className="text-body-md text-muted-foreground">Loading conversation…</p> : null}
          {messages.map((message) => (
            <article key={message.id} className="rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted-foreground">
                <Badge variant={message.channel === "internal" ? "secondary" : "outline"}>
                  {channelLabel(message.channel)}
                </Badge>
                <span>{message.author}</span>
                <time dateTime={message.at}>{formatWhen(message.at)}</time>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-body-md text-foreground">{message.body}</p>
            </article>
          ))}
        </div>

        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-label-md text-foreground">
              Reply channel
              <Select
                options={CHANNELS}
                value={channel}
                onValueChange={setChannel}
                aria-label="Reply channel"
                className="max-w-40"
              />
            </label>
            <Select
              key={tagKey}
              options={TAGS.filter((tag) => !tags.includes(tag.value)).map((tag) => ({ ...tag }))}
              placeholder="Add a tag"
              aria-label="Add tag"
              className="max-w-48"
              onValueChange={(tag) =>
                void runAction("tag", { tag }, "", "", "Tag added.").then((ok) => {
                  if (ok) setTagKey((current) => current + 1);
                })
              }
            />
            <Select
              options={savedReplies.map((reply) => ({ value: reply.id, label: reply.title }))}
              value={savedReplyId}
              placeholder="Insert saved reply"
              aria-label="Saved replies"
              className="max-w-56"
              onValueChange={(id) => {
                const reply = savedReplies.find((item) => item.id === id);
                if (!reply) return;
                setSavedReplyId(id);
                setComposer(reply.body);
              }}
            />
          </div>
          <Textarea
            rows={4}
            value={composer}
            onChange={(event) => setComposer(event.target.value)}
            placeholder="Write a reply or an internal note"
            aria-label="Reply body"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={action.pending}
              disabled={!composer.trim()}
              onClick={() => void sendComposer("reply")}
            >
              Send reply
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={action.pending}
              disabled={!composer.trim()}
              onClick={() => void sendComposer("internal_note")}
            >
              Add internal note
            </Button>
          </div>

          {canManageReplies ? (
            <div className="space-y-3 rounded-md border border-border bg-surface-low p-3">
              <Button variant="ghost" size="sm" onClick={() => setReplyEditorOpen((open) => !open)}>
                Manage saved replies
              </Button>
              {replyEditorOpen ? (
                <div className="space-y-2">
                  <Input
                    value={replyTitle}
                    onChange={(event) => setReplyTitle(event.target.value)}
                    placeholder="Saved reply title"
                    aria-label="Saved reply title"
                  />
                  <Textarea
                    rows={3}
                    value={replyBody}
                    onChange={(event) => setReplyBody(event.target.value)}
                    placeholder="Saved reply text"
                    aria-label="Saved reply body"
                  />
                  <Button
                    size="sm"
                    loading={upsert.pending}
                    disabled={!replyTitle.trim() || !replyBody.trim()}
                    onClick={() => void saveReply()}
                  >
                    Save reply
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <aside aria-label="Customer details" className="space-y-4 rounded-lg border border-border bg-card p-4">
        <div>
          <h2 className="text-title-md text-foreground">Customer</h2>
          {customer ? (
            <>
              <p className="text-body-md text-foreground">{customer.name}</p>
              <Badge variant="secondary">{humanize(customer.status ?? "active")}</Badge>
            </>
          ) : (
            <p className="text-body-md text-muted-foreground">
              {detail.loading ? "Loading customer…" : "Not available."}
            </p>
          )}
        </div>

        {customer ? (
          <>
            <div>
              <h3 className="text-label-md text-muted-foreground">Risk flags</h3>
              {customer.riskFlags.length ? (
                <ul className="mt-1 flex flex-wrap gap-1">
                  {customer.riskFlags.map((flag) => (
                    <li key={flag}>
                      <Badge variant="outline">{humanize(flag)}</Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-body-sm text-muted-foreground">No risk flags</p>
              )}
            </div>
            <div>
              <h3 className="text-label-md text-muted-foreground">Recent bookings</h3>
              <ul className="mt-1 space-y-2">
                {customer.recentBookings.map((booking) => (
                  <li key={booking.id} className="flex flex-wrap items-center gap-2 text-body-sm">
                    <span className="font-medium">{booking.publicCode}</span>
                    <span className="text-muted-foreground">{booking.title ?? "Listing removed"}</span>
                    <Badge variant="secondary">{humanize(booking.status)}</Badge>
                  </li>
                ))}
              </ul>
            </div>
            <dl className="space-y-2 text-body-sm">
              <div>
                <dt className="text-muted-foreground">Money summary</dt>
                <dd>{customer.moneySummary ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Other tickets</dt>
                <dd className="tabular-nums">{customer.otherTickets ?? 0}</dd>
              </div>
            </dl>
            <Button asChild variant="secondary" size="sm">
              <Link href={profileRoute}>Open full customer profile</Link>
            </Button>
          </>
        ) : null}
      </aside>

      <ReasonCodeDialog
        open={escalateOpen}
        title="Escalate ticket"
        description="The ticket is handed to a Super Admin with your reason in the audit log."
        confirmLabel="Escalate"
        options={ESCALATION_REASONS}
        onCancel={() => setEscalateOpen(false)}
        onConfirm={({ code, note }) =>
          void runAction("escalate", {}, note, code, "Escalated to a Super Admin.").then((ok) => {
            if (ok) setEscalateOpen(false);
          })
        }
      />
      <ReasonCodeDialog
        open={resolveOpen}
        title="Resolve ticket"
        description="Resolving sends the customer a one-tap satisfaction survey."
        confirmLabel="Resolve & send survey"
        reasonLabel="Cause"
        options={CAUSES}
        onCancel={() => setResolveOpen(false)}
        onConfirm={({ code, note }) =>
          void runAction("resolve", { cause: code }, note, code, "Ticket resolved; survey sent.").then(
            (ok) => {
              if (ok) setResolveOpen(false);
            },
          )
        }
      />
    </>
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
