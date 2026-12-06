"use client";

import { AdminTime } from "@/components/ui/local-time";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatCents } from "@/lib/search/format";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type RpcRecord = Record<string, unknown>;

type TimelineRow = {
  id: string;
  at: string;
  kind: string;
  title: string;
  detail: string;
  route?: string;
  amount: number | null;
  code: string;
};

type BookingRow = {
  id: string;
  code: string;
  listing: string;
  role: string;
  status: string;
  start: string;
  total: number | null;
};

type MoneyRow = {
  id: string;
  kind: string;
  code: string;
  at: string;
  amount: number | null;
  status: string;
};

type LinkedRow = {
  id: string;
  userId: string;
  name: string;
  reason: string;
  match: string;
  at: string;
  route: string;
};

type MessageRow = {
  id: string;
  at: string;
  from: string;
  body: string;
  thread: string;
};

type LocalNote = { id: string; body: string; at: string };

type ReasonDialog = "reveal" | "messages" | "restrict" | "suspend" | "reactivate" | null;
type EmailDialog = "email" | "payout" | null;
type AccountStatus = "restricted" | "suspended" | "active";

const REASONS: ReasonOption[] = [
  { value: "fraud", label: "Fraud or chargeback" },
  { value: "safety", label: "Safety concern" },
  { value: "abuse", label: "Abuse or harassment" },
  { value: "verification", label: "Verification failure" },
  { value: "dispute", label: "Dispute or complaint" },
  { value: "other", label: "Other" },
];

const EMAIL_KINDS: ReasonOption[] = [
  { value: "receipt", label: "Receipt" },
  { value: "verification", label: "Verification link" },
  { value: "sign_in", label: "Sign-in link" },
  { value: "payout_setup", label: "Payout setup link" },
];

const REASON_COPY: Record<Exclude<ReasonDialog, null>, {
  title: string;
  description: string;
  confirmLabel: string;
}> = {
  reveal: {
    title: "Reveal contact details",
    description: "The full address, phone and reason code are written to the staff audit log.",
    confirmLabel: "Reveal",
  },
  messages: {
    title: "Open message threads",
    description: "Message bodies are private. Opening them requires a reason code and is audited.",
    confirmLabel: "Open messages",
  },
  restrict: {
    title: "Restrict this account",
    description: "Restrictions are recorded against the staff account that applies them.",
    confirmLabel: "Restrict account",
  },
  suspend: {
    title: "Suspend this account",
    description: "Suspension signs the customer out until staff reactivate the account.",
    confirmLabel: "Suspend account",
  },
  reactivate: {
    title: "Reactivate this account",
    description: "Reactivation clears suspension and restores sign-in.",
    confirmLabel: "Reactivate account",
  },
};

const STATUS_LABEL: Record<AccountStatus, string> = {
  restricted: "Restriction",
  suspended: "Suspension",
  active: "Reactivation",
};

function record(value: unknown): RpcRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RpcRecord)
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asText(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asCents(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function humanize(value: string): string {
  if (!value) return "";
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** Rows keep the raw ISO value (so they sort correctly); cells render it with <AdminTime>. */
const when = (value: unknown) => <AdminTime iso={asText(value)} />;

function money(value: number | null): string {
  return value === null ? "—" : formatCents(value);
}

function normalizeSignals(payload: unknown) {
  return list(payload).map((item, index) => {
    if (typeof item === "string") {
      return { id: `signal-${index}`, text: item, at: "" };
    }
    const row = record(item);
    const kind = humanize(asText(row.kind, "Signal"));
    const detail = asText(row.detail ?? row.title);
    return {
      id: asText(row.id, `signal-${index}`),
      text: detail ? `${kind}: ${detail}` : kind,
      at: asText(row.at),
    };
  });
}

function normalizeTimeline(payload: unknown): TimelineRow[] {
  const raw = record(payload);
  return list(raw.items ?? raw.events).map((item, index) => {
    const row = record(item);
    const kind = asText(row.kind, "event");
    const code = asText(row.publicCode ?? row.bookingCode);
    const status = asText(row.status ?? row.stage ?? row.result);
    const amount = asCents(row.amountCents ?? row.totalCents ?? row.decisionCents);
    const fallbackTitle = code ? `${humanize(kind)} ${code}` : humanize(kind);
    const detailParts = [status, amount === null ? "" : formatCents(amount), asText(row.topic ?? row.label)]
      .filter(Boolean);
    return {
      id: asText(row.id, `${kind}-${index}`),
      at: asText(row.at ?? row.createdAt),
      kind,
      title: asText(row.title, fallbackTitle),
      detail: asText(row.detail, detailParts.join(" · ")),
      route: asText(row.route) || undefined,
      amount,
      code,
    };
  });
}

function normalizeProfile(payload: unknown) {
  const raw = record(payload);
  const overview = record(raw.overview);
  const merged: RpcRecord = { ...raw, ...overview };
  const support = record(raw.support ?? raw);
  const moneySummary = record(raw.moneySummary ?? raw);
  const linked = record(raw.linked ?? raw);
  const rating = merged.rating;

  return {
    name: asText(merged.maskedName ?? merged.name, "Customer"),
    email: asText(merged.emailMasked ?? merged.email_masked),
    phone: asText(merged.phoneMasked ?? merged.phone_masked),
    city: asText(merged.city),
    status: humanize(asText(merged.status, "active")),
    rating: typeof rating === "number" && Number.isFinite(rating) ? rating.toFixed(1) : "—",
    bookingsCount: asNumber(merged.bookingsCount ?? merged.bookings_count),
    listingsCount: asNumber(merged.listingsCount ?? merged.listings_count),
    spentCents: asCents(merged.spentCents ?? moneySummary.paidCents),
    earnedCents: asCents(merged.earnedCents ?? moneySummary.ownedCents),
    openTickets: asNumber(support.openTickets ?? raw.openTickets),
    openDisputes: asNumber(support.openDisputes ?? raw.openDisputes),
    balanceOwedCents: asCents(merged.balanceOwedCents),
    payoutStatus: humanize(asText(merged.payoutStatus ?? merged.payout_status)),
    verification: humanize(asText(merged.verification)),
    signals: normalizeSignals(raw.signals ?? overview.signals),
    bookingsRaw: list(raw.recentBookings ?? merged.recentBookings),
    supportCounts: {
      tickets: asNumber(support.tickets),
      disputes: asNumber(support.disputes),
    },
    linkedCounts: [
      { label: "Cards", value: asNumber(linked.cards ?? raw.linkedCards) },
      { label: "Devices", value: asNumber(linked.devices ?? raw.linkedDevices) },
      { label: "Phone matches", value: asNumber(linked.phoneMatches ?? raw.phoneMatches) },
      { label: "Bank matches", value: asNumber(linked.bankMatches ?? raw.bankMatches) },
    ],
    moneySummary: [
      { label: "Held", value: asCents(moneySummary.heldCents) },
      { label: "Refunded", value: asCents(moneySummary.refundedCents) },
    ],
  };
}

function normalizeBookings(payload: unknown, timeline: TimelineRow[]): BookingRow[] {
  const rows = list(payload).map((item, index) => {
    const row = record(item);
    return {
      id: asText(row.id, `booking-${index}`),
      code: asText(row.publicCode ?? row.bookingCode),
      listing: asText(row.listingTitle),
      role: humanize(asText(row.role)),
      status: humanize(asText(row.status)),
      start: asText(row.startDate ?? row.startAt),
      total: asCents(row.totalCents),
    };
  });
  if (rows.length) return rows;
  return timeline
    .filter((row) => row.kind === "booking")
    .map((row) => ({
      id: row.id,
      code: row.code,
      listing: "—",
      role: "—",
      status: humanize(row.detail),
      start: row.at,
      total: row.amount,
    }));
}

function normalizeMoneyRows(timeline: TimelineRow[]): MoneyRow[] {
  return timeline
    .filter((row) => row.kind === "payment" || row.kind === "refund" || row.kind === "payout")
    .map((row) => ({
      id: row.id,
      kind: humanize(row.kind),
      code: row.code || "—",
      at: row.at,
      amount: row.amount,
      status: humanize(row.detail),
    }));
}

function normalizeLinked(payload: unknown): LinkedRow[] {
  const raw = record(payload);
  return list(raw.items ?? raw.links).map((item, index) => {
    const row = record(item);
    const userId = asText(row.userId);
    const match = asText(row.match ?? row.matchedOn);
    return {
      id: asText(row.id, `${userId || "link"}-${index}`),
      userId,
      name: asText(row.name, "Unknown account"),
      reason: humanize(asText(row.reason ?? row.kind, "Linked account")),
      match,
      at: asText(row.at),
      route: asText(row.profileRoute) || (userId ? `/admin/customers/${userId}` : ""),
    };
  });
}

function normalizeMessages(payload: unknown): MessageRow[] {
  const raw = record(payload);
  const rows: MessageRow[] = [];
  list(raw.items ?? raw.threads).forEach((item, threadIndex) => {
    const thread = record(item);
    const label = asText(thread.bookingCode ?? thread.publicCode, `Thread ${threadIndex + 1}`);
    const messages = list(thread.messages);
    if (!messages.length) {
      rows.push({
        id: asText(thread.id, `message-${threadIndex}`),
        at: asText(thread.at ?? thread.createdAt),
        from: asText(thread.from ?? thread.senderId, "Unknown"),
        body: asText(thread.body),
        thread: label,
      });
      return;
    }
    messages.forEach((value, messageIndex) => {
      const message = record(value);
      rows.push({
        id: asText(message.id, `${label}-${messageIndex}`),
        at: asText(message.createdAt ?? message.at),
        from: asText(message.from ?? message.senderId, "Unknown"),
        body: asText(message.body),
        thread: label,
      });
    });
  });
  return rows;
}

function revealText(payload: unknown): string {
  const raw = record(payload);
  const direct = asText(raw.value ?? raw.email ?? raw.phone);
  if (direct) return direct;
  const detail = record(raw.detail);
  const parts = Object.entries(detail)
    .filter(([, value]) => typeof value === "string" && value.length > 0)
    .map(([key, value]) => `${humanize(key)}: ${String(value)}`);
  return parts.join(" · ") || "No value was revealed.";
}

/** Dense customer investigation view: masked overview, audited reads and append-only notes. */
export function CustomerProfileView({ userId }: { userId: string }) {
  const [reasonDialog, setReasonDialog] = useState<ReasonDialog>(null);
  const [emailDialog, setEmailDialog] = useState<EmailDialog>(null);
  const [emailKind, setEmailKind] = useState("receipt");
  const [emailReason, setEmailReason] = useState("");
  const [revealed, setRevealed] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRow[] | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<TimelineRow | null>(null);
  const [noteBody, setNoteBody] = useState("");
  const [localNotes, setLocalNotes] = useState<LocalNote[]>([]);

  const profile = useStaffData("staff_customer_profile", { p_user: userId });
  const timeline = useStaffData("staff_customer_timeline", { p_user: userId });
  const linked = useStaffData("staff_customer_linked", { p_user: userId });
  const revealAct = useStaffAction("staff_reveal");
  const messagesAct = useStaffAction("staff_open_messages");
  const noteAct = useStaffAction("staff_add_note");
  const emailAct = useStaffAction("staff_queue_email");
  const statusAct = useStaffAction("staff_set_account_status");

  const view = normalizeProfile(profile.data);
  const timelineRows = normalizeTimeline(timeline.data);
  const bookingRows = normalizeBookings(view.bookingsRaw, timelineRows);
  const moneyRows = normalizeMoneyRows(timelineRows);
  const linkedRows = normalizeLinked(linked.data);
  const timelineNotes: LocalNote[] = timelineRows
    .filter((row) => row.kind === "note")
    .map((row) => ({ id: row.id, body: row.detail, at: row.at }));
  const notes = [...localNotes, ...timelineNotes];

  const actionError =
    revealAct.error ?? messagesAct.error ?? noteAct.error ?? emailAct.error ?? statusAct.error;

  async function reveal(reason: { code: string; note: string }) {
    const result = await revealAct.run({
      p_user: userId,
      p_kind: "contact",
      p_reason: reason.note,
      p_code: reason.code,
    });
    if (!result) return;
    setRevealed(revealText(result));
    toast.success("Contact details revealed and logged.");
  }

  async function openMessages(reason: { code: string; note: string }) {
    const result = await messagesAct.run({
      p_user: userId,
      p_reason: reason.note,
      p_code: reason.code,
    });
    if (!result) return;
    setMessages(normalizeMessages(result));
    toast.success("Messages opened and logged.");
  }

  async function changeStatus(status: AccountStatus, reason: { code: string; note: string }) {
    const result = await statusAct.run({
      p_user: userId,
      p_status: status,
      p_reason: `${reason.code}: ${reason.note}`,
      p_expires_at: null,
    });
    if (!result) return;
    toast.success(`${STATUS_LABEL[status]} applied.`);
    await profile.refresh();
  }

  async function queueEmail() {
    if (!emailReason.trim() || !emailDialog) return;
    const kind = emailDialog === "payout" ? "payout_setup" : emailKind;
    const result = await emailAct.run({
      p_user: userId,
      p_kind: kind,
      p_reason: emailReason.trim(),
    });
    if (!result) return;
    toast.success("Email queued.");
    setEmailDialog(null);
    setEmailReason("");
  }

  async function addNote() {
    if (!noteBody.trim()) return;
    const body = noteBody.trim();
    const result = await noteAct.run({ p_user: userId, p_body: body });
    if (!result) return;
    setLocalNotes((current) => [
      { id: asText(record(result).id, `note-${Date.now()}`), body, at: new Date().toISOString() },
      ...current,
    ]);
    setNoteBody("");
    toast.success("Staff note added.");
  }

  function confirmReason(reason: { code: string; note: string }) {
    const dialog = reasonDialog;
    setReasonDialog(null);
    if (dialog === "reveal") void reveal(reason);
    else if (dialog === "messages") void openMessages(reason);
    else if (dialog === "restrict") void changeStatus("restricted", reason);
    else if (dialog === "suspend") void changeStatus("suspended", reason);
    else if (dialog === "reactivate") void changeStatus("active", reason);
  }

  const overviewCards = [
    { label: "Bookings", value: String(view.bookingsCount) },
    { label: "Listings", value: String(view.listingsCount) },
    { label: "Spent", value: money(view.spentCents) },
    { label: "Earned", value: money(view.earnedCents) },
    { label: "Open tickets", value: String(view.openTickets) },
    { label: "Open disputes", value: String(view.openDisputes) },
    { label: "Balance owed", value: money(view.balanceOwedCents) },
    { label: "Payout status", value: view.payoutStatus || "—" },
    { label: "Rating", value: view.rating },
    { label: "Verification", value: view.verification || "—" },
  ];

  const timelineColumns: DataTableColumn<TimelineRow>[] = [
    {
      key: "when",
      header: "When",
      cell: (row) => <span className="text-body-sm text-muted-foreground">{when(row.at)}</span>,
      sortValue: (row) => row.at,
    },
    {
      key: "kind",
      header: "Type",
      cell: (row) => <Badge variant="secondary">{humanize(row.kind)}</Badge>,
      sortValue: (row) => row.kind,
    },
    {
      key: "event",
      header: "Event",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.title}</span>
          <span className="block truncate text-body-sm text-muted-foreground">{row.detail}</span>
        </span>
      ),
      sortValue: (row) => row.title,
    },
  ];

  const bookingColumns: DataTableColumn<BookingRow>[] = [
    {
      key: "reference",
      header: "Booking",
      cell: (row) => <span className="font-medium text-foreground">{row.code || "—"}</span>,
      sortValue: (row) => row.code,
    },
    {
      key: "listing",
      header: "Listing",
      cell: (row) => row.listing || "—",
      sortValue: (row) => row.listing,
    },
    {
      key: "role",
      header: "Role",
      cell: (row) => row.role || "—",
      sortValue: (row) => row.role,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status || "—"}</Badge>,
      sortValue: (row) => row.status,
    },
    {
      key: "start",
      header: "Start",
      cell: (row) => when(row.start),
      sortValue: (row) => row.start,
    },
    {
      key: "total",
      header: "Total",
      cell: (row) => money(row.total),
      numeric: true,
      sortValue: (row) => row.total ?? 0,
    },
  ];

  const moneyColumns: DataTableColumn<MoneyRow>[] = [
    {
      key: "kind",
      header: "Type",
      cell: (row) => <Badge variant="secondary">{row.kind}</Badge>,
      sortValue: (row) => row.kind,
    },
    {
      key: "reference",
      header: "Reference",
      cell: (row) => row.code,
      sortValue: (row) => row.code,
    },
    {
      key: "when",
      header: "When",
      cell: (row) => when(row.at),
      sortValue: (row) => row.at,
    },
    {
      key: "amount",
      header: "Amount",
      cell: (row) => money(row.amount),
      numeric: true,
      sortValue: (row) => row.amount ?? 0,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => row.status || "—",
      sortValue: (row) => row.status,
    },
  ];

  const linkedColumns: DataTableColumn<LinkedRow>[] = [
    {
      key: "name",
      header: "Account",
      cell: (row) =>
        row.route ? (
          <Button asChild variant="link" size="sm">
            <Link href={row.route}>{row.name}</Link>
          </Button>
        ) : (
          row.name
        ),
      sortValue: (row) => row.name,
    },
    {
      key: "match",
      header: "Matched on",
      cell: (row) => row.match || "—",
      sortValue: (row) => row.match,
    },
    {
      key: "reason",
      header: "Reason",
      cell: (row) => row.reason,
      sortValue: (row) => row.reason,
    },
    {
      key: "when",
      header: "Last seen",
      cell: (row) => when(row.at),
      sortValue: (row) => row.at,
    },
  ];

  const messageColumns: DataTableColumn<MessageRow>[] = [
    {
      key: "thread",
      header: "Thread",
      cell: (row) => row.thread,
      sortValue: (row) => row.thread,
    },
    {
      key: "when",
      header: "When",
      cell: (row) => when(row.at),
      sortValue: (row) => row.at,
    },
    {
      key: "from",
      header: "From",
      cell: (row) => row.from,
      sortValue: (row) => row.from,
    },
    {
      key: "body",
      header: "Message",
      cell: (row) => <span className="block max-w-md truncate">{row.body}</span>,
      sortValue: (row) => row.body,
    },
  ];

  return (
    <div className="space-y-5">
      {profile.error ? (
        <Banner
          tone="error"
          title="The customer profile could not be loaded"
          description={profile.error}
          action={<Button size="sm" onClick={() => void profile.refresh()}>Retry</Button>}
        />
      ) : null}
      {profile.loading && !profile.data ? <p role="status" className="text-body-md text-muted-foreground">Loading customer profile…</p> : null}
      {actionError ? <Banner tone="error" title={actionError} /> : null}

      <section aria-labelledby="customer-overview" className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-border bg-card p-4 lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="customer-overview" className="text-title-lg text-foreground">{view.name}</h2>
              <p className="mt-1 text-body-sm text-muted-foreground">
                {view.city ? `${view.city} · ` : ""}Status {view.status}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                loading={revealAct.pending}
                onClick={() => setReasonDialog("reveal")}
              >
                Reveal contact
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={statusAct.pending}
                onClick={() => setReasonDialog("reactivate")}
              >
                Reactivate
              </Button>
            </div>
          </div>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-body-sm text-muted-foreground">Email</dt>
              <dd className="break-all">{view.email || "—"}</dd>
            </div>
            <div>
              <dt className="text-body-sm text-muted-foreground">Phone</dt>
              <dd>{view.phone || "—"}</dd>
            </div>
          </dl>
          {revealed ? (
            <p role="status" className="mt-3 rounded-md bg-surface-low p-3 text-body-sm">
              Revealed: {revealed}
            </p>
          ) : (
            <p className="mt-3 text-body-sm text-muted-foreground">
              Contact details stay masked until a logged Reveal.
            </p>
          )}
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <h2 className="text-title-md text-foreground">Watch for</h2>
          {view.signals.length ? (
            <ul className="mt-3 space-y-2">
              {view.signals.map((signal) => (
                <li key={signal.id} className="flex flex-wrap items-center gap-2 text-body-sm">
                  <Badge variant="outline">Signal</Badge>
                  <span>{signal.text}</span>
                  {signal.at ? <span className="text-muted-foreground">{when(signal.at)}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-body-sm text-muted-foreground">No automatic signals on this account.</p>
          )}
        </div>
      </section>

      <section aria-label="Quick actions" className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-md text-foreground">Quick actions</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/admin/support">New ticket</Link>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => {
            setEmailKind("receipt");
            setEmailDialog("email");
          }}>
            Resend email
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setEmailDialog("payout")}>
            Payout reminder
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled
            title="No confirmed flag RPC. Use the Reviews or Listings module to flag content."
          >
            Flag
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setReasonDialog("restrict")}>
            Restrict
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setReasonDialog("suspend")}>
            Suspend
          </Button>
        </div>
      </section>

      <section aria-label="Customer numbers" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {overviewCards.map((card) => (
          <div key={card.label} className="rounded-lg border border-border bg-card p-3">
            <p className="text-body-sm text-muted-foreground">{card.label}</p>
            <p className="mt-1 text-title-md text-foreground">{card.value}</p>
          </div>
        ))}
      </section>

      <Tabs defaultValue="timeline">
        <TabsList aria-label="Customer profile sections">
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
          <TabsTrigger value="bookings">Bookings</TabsTrigger>
          <TabsTrigger value="money">Money</TabsTrigger>
          <TabsTrigger value="messages">Messages</TabsTrigger>
          <TabsTrigger value="support">Support</TabsTrigger>
          <TabsTrigger value="links">Devices &amp; links</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline">
          {timeline.error ? <Banner tone="error" title={timeline.error} /> : null}
          <DataTable
            rows={timelineRows}
            columns={timelineColumns}
            rowKey={(row) => row.id}
            searchText={(row) => `${row.kind} ${row.title} ${row.detail} ${row.code}`}
            searchPlaceholder="Search events"
            loading={timeline.loading}
            error={timeline.error}
            noAccess={false}
            onRetry={() => void timeline.refresh()}
            onRowClick={setSelectedEvent}
            emptyTitle="No timeline events"
            emptyDescription="Bookings, payments, tickets and sign-ins appear here."
          />
        </TabsContent>

        <TabsContent value="bookings">
          <DataTable
            rows={bookingRows}
            columns={bookingColumns}
            rowKey={(row) => row.id}
            searchText={(row) => `${row.code} ${row.listing} ${row.role} ${row.status}`}
            searchPlaceholder="Search bookings"
            emptyTitle="No bookings"
            emptyDescription="Recent renter and owner bookings appear here."
          />
        </TabsContent>

        <TabsContent value="money">
          <div className="mb-3 grid gap-2 sm:grid-cols-2">
            {view.moneySummary.map((item) => (
              <div key={item.label} className="rounded-md border border-border bg-card p-3">
                <p className="text-body-sm text-muted-foreground">{item.label}</p>
                <p className="mt-1 text-title-md">{money(item.value)}</p>
              </div>
            ))}
          </div>
          <DataTable
            rows={moneyRows}
            columns={moneyColumns}
            rowKey={(row) => row.id}
            searchText={(row) => `${row.kind} ${row.code} ${row.status}`}
            searchPlaceholder="Search payments and refunds"
            emptyTitle="No money movements"
            emptyDescription="Payments and refunds from the timeline appear here."
          />
        </TabsContent>

        <TabsContent value="messages">
          {messages === null ? (
            <Banner
              tone="info"
              title="Messages are private"
              description="Open them only with a reason code. The access is written to the audit log."
              action={
                <Button size="sm" onClick={() => setReasonDialog("messages")}>Open messages</Button>
              }
            />
          ) : (
            <div className="space-y-3">
              <p className="text-body-sm text-muted-foreground">
                Message access was logged. The threads below are read-only.
              </p>
              <DataTable
                rows={messages}
                columns={messageColumns}
                rowKey={(row) => row.id}
                searchText={(row) => `${row.thread} ${row.from} ${row.body}`}
                searchPlaceholder="Search opened messages"
                emptyTitle="No message threads"
                emptyDescription="This customer has no booking message threads."
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="support">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="text-body-sm text-muted-foreground">Tickets</p>
              <p className="mt-1 text-title-md">{view.supportCounts.tickets}</p>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="text-body-sm text-muted-foreground">Open tickets</p>
              <p className="mt-1 text-title-md">{view.openTickets}</p>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="text-body-sm text-muted-foreground">Disputes (open)</p>
              <p className="mt-1 text-title-md">{view.supportCounts.disputes} ({view.openDisputes})</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button asChild variant="secondary" size="sm">
              <Link href="/admin/support">Open support inbox</Link>
            </Button>
            <Button asChild variant="secondary" size="sm">
              <Link href="/admin/disputes">Open disputes</Link>
            </Button>
          </div>
        </TabsContent>

        <TabsContent value="links">
          {linked.error ? <Banner tone="error" title={linked.error} /> : null}
          <div className="mb-3 grid gap-2 sm:grid-cols-4">
            {view.linkedCounts.map((item) => (
              <div key={item.label} className="rounded-md border border-border bg-card p-3">
                <p className="text-body-sm text-muted-foreground">{item.label}</p>
                <p className="mt-1 text-title-md">{item.value}</p>
              </div>
            ))}
          </div>
          <DataTable
            rows={linkedRows}
            columns={linkedColumns}
            rowKey={(row) => row.id}
            searchText={(row) => `${row.name} ${row.match} ${row.reason}`}
            searchPlaceholder="Search linked accounts"
            loading={linked.loading}
            error={linked.error}
            onRetry={() => void linked.refresh()}
            emptyTitle="No linked accounts"
            emptyDescription="Shared cards, devices, phone numbers and payout banks appear here."
          />
        </TabsContent>

        <TabsContent value="notes">
          <div className="rounded-lg border border-border bg-card p-4">
            <label className="grid gap-2" htmlFor="staff-note">
              <span className="text-label-md text-foreground">Add a staff note</span>
              <Textarea
                id="staff-note"
                rows={3}
                value={noteBody}
                onChange={(event) => setNoteBody(event.target.value)}
                placeholder="What should the next staff member know?"
              />
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button size="sm" loading={noteAct.pending} disabled={!noteBody.trim()} onClick={() => void addNote()}>
                Add note
              </Button>
              <span className="text-body-sm text-muted-foreground">Notes are append-only and cannot be edited.</span>
            </div>
          </div>
          <div className="mt-3 space-y-2">
            {notes.length ? notes.map((note) => (
              <div key={note.id} className="rounded-md border border-border bg-card p-3">
                <p className="text-body-sm text-muted-foreground">{when(note.at)}</p>
                <p className="mt-1 whitespace-pre-wrap text-body-md">{note.body}</p>
              </div>
            )) : (
              <p className="text-body-sm text-muted-foreground">No staff notes on this profile.</p>
            )}
          </div>
        </TabsContent>
      </Tabs>

      <DetailPanel
        open={Boolean(selectedEvent)}
        title={selectedEvent?.title ?? ""}
        subtitle={selectedEvent ? <>{humanize(selectedEvent.kind)} · {when(selectedEvent.at)}</> : undefined}
        onClose={() => setSelectedEvent(null)}
        actions={selectedEvent?.route ? (
          <Button asChild variant="secondary" size="sm">
            <Link href={selectedEvent.route}>Open record</Link>
          </Button>
        ) : null}
      >
        {selectedEvent ? (
          <dl className="grid gap-3 text-body-md">
            <div><dt className="text-body-sm text-muted-foreground">Type</dt><dd>{humanize(selectedEvent.kind)}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Detail</dt><dd>{selectedEvent.detail || "—"}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Reference</dt><dd>{selectedEvent.code || "—"}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">When</dt><dd>{when(selectedEvent.at)}</dd></div>
            <div>
              <dt className="text-body-sm text-muted-foreground">Amount</dt>
              <dd>{money(selectedEvent.amount)}</dd>
            </div>
          </dl>
        ) : null}
      </DetailPanel>

      <ReasonCodeDialog
        open={reasonDialog !== null}
        title={reasonDialog ? REASON_COPY[reasonDialog].title : ""}
        description={reasonDialog ? REASON_COPY[reasonDialog].description : undefined}
        confirmLabel={reasonDialog ? REASON_COPY[reasonDialog].confirmLabel : "Confirm"}
        options={REASONS}
        onCancel={() => setReasonDialog(null)}
        onConfirm={confirmReason}
      />

      <Dialog open={emailDialog !== null} onOpenChange={(open) => (!open ? setEmailDialog(null) : undefined)}>
        <DialogContent
          title={emailDialog === "payout" ? "Send a payout reminder" : "Resend an email"}
          description="The email is queued, not sent directly from the browser. The reason is audited."
          footer={
            <>
              <Button variant="secondary" onClick={() => setEmailDialog(null)}>Cancel</Button>
              <Button
                loading={emailAct.pending}
                disabled={!emailReason.trim()}
                onClick={() => void queueEmail()}
              >
                Queue email
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <label className="grid gap-2" htmlFor="email-kind">
              <span className="text-label-md text-foreground">Email kind</span>
              <Select
                id="email-kind"
                options={EMAIL_KINDS}
                value={emailDialog === "payout" ? "payout_setup" : emailKind}
                disabled={emailDialog === "payout"}
                onValueChange={setEmailKind}
              />
            </label>
            <label className="grid gap-2" htmlFor="email-reason">
              <span className="text-label-md text-foreground">Reason</span>
              <Textarea
                id="email-reason"
                rows={3}
                value={emailReason}
                onChange={(event) => setEmailReason(event.target.value)}
                placeholder="Why is this email being queued?"
              />
            </label>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
