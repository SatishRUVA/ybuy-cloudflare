"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCents } from "@/lib/search/format";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type UserRow = {
  id: string;
  name: string;
  emailMasked: string;
  phoneMasked: string;
  status: string;
  role: string;
  bookings: number;
  listings: number;
  spentCents: number;
  createdAt: string;
  profileRoute: string | null;
};

type OwnerRow = {
  id: string;
  name: string;
  emailMasked: string;
  payoutStatus: string;
  heldCents: number;
  listings: number;
  rentals: number;
  earningsCents: number;
  feesCents: number;
  cancellations: number;
  profileRoute: string | null;
};

type ListingRow = {
  id: string;
  publicCode: string;
  title: string;
  ownerName: string;
  status: string;
  priceCents: number;
  reviewValueCents: number;
  itemValueCents: number;
  createdAt: string;
  reason: string | null;
};

type BookingRow = {
  id: string;
  publicCode: string;
  renterName: string;
  ownerName: string;
  listingTitle: string;
  status: string;
  totalCents: number;
  holdCents: number;
  startDate: string;
  termsVersion: string;
};

type AuctionRow = {
  id: string;
  publicCode: string;
  listingTitle: string;
  status: string;
  floorCents: number;
  capCents: number;
  currentBidCents: number | null;
  bids: number;
  endsAt: string;
  ruleVersion: string;
};

type DailyStats = {
  range: string;
  users: number;
  activeRenters: number;
  activeOwners: number;
  liveListings: number;
  pendingReviews: number;
  activeBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  liveAuctions: number;
  openDisputes: number;
  openTickets: number;
  gmvCents: number;
  revenueCents: number;
  refundsCents: number;
  paymentFailures: number;
};

const LISTING_REASONS: ReasonOption[] = [
  { value: "meets_rules", label: "Meets listing rules" },
  { value: "value_mismatch", label: "Value does not match" },
  { value: "prohibited_item", label: "Prohibited item" },
  { value: "safety", label: "Safety concern" },
  { value: "other", label: "Other" },
];

const BOOKING_REASONS: ReasonOption[] = [
  { value: "customer_request", label: "Customer request" },
  { value: "handoff", label: "Handoff problem" },
  { value: "no_show", label: "No show" },
  { value: "policy", label: "Policy" },
  { value: "other", label: "Other" },
];

const OWNER_REASONS: ReasonOption[] = [
  { value: "payout_setup", label: "Payout setup" },
  { value: "risk_review", label: "Risk review" },
  { value: "cancellation_review", label: "Cancellation review" },
  { value: "other", label: "Other" },
];

const AUCTION_REASONS: ReasonOption[] = [
  { value: "rule_breach", label: "Rule breach" },
  { value: "suspicious_bidding", label: "Suspicious bidding" },
  { value: "safety", label: "Safety concern" },
  { value: "other", label: "Other" },
];

const RANGES: ReasonOption[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];

type DialogState = {
  action: string;
  title: string;
  confirmLabel: string;
  options: readonly ReasonOption[];
};

type ActionSpec = {
  action: string;
  label: string;
  variant?: "primary" | "secondary" | "destructive";
};

const human = (value: string) => value.replaceAll("_", " ");

function formatDay(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

function formatMoment(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function statusOptions(rows: readonly { status: string }[], current: string): ReasonOption[] {
  const values = new Set(rows.map((row) => row.status));
  values.delete("all");
  values.add(current);
  return [
    { value: "all", label: "All statuses" },
    ...Array.from(values)
      .filter((value) => value !== "all")
      .sort()
      .map((value) => ({ value, label: human(value) })),
  ];
}

function StatusFilter({
  value,
  rows,
  label,
  onChange,
}: {
  value: string;
  rows: readonly { status: string }[];
  label: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-label-md text-foreground">
      Status
      <Select
        options={statusOptions(rows, value)}
        value={value}
        onValueChange={onChange}
        aria-label={label}
        className="max-w-56"
      />
    </label>
  );
}

function Summary({ items }: { items: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.label}>
          <dt className="text-body-sm text-muted-foreground">{item.label}</dt>
          <dd className="break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ActionButtons({
  specs,
  pending,
  onPick,
}: {
  specs: readonly ActionSpec[];
  pending: boolean;
  onPick: (spec: ActionSpec) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {specs.map((spec) => (
        <Button
          key={spec.action}
          size="sm"
          variant={spec.variant ?? "secondary"}
          disabled={pending}
          onClick={() => onPick(spec)}
        >
          {spec.label}
        </Button>
      ))}
    </div>
  );
}

function ReasonDialog({
  state,
  pending,
  onCancel,
  onConfirm,
}: {
  state: DialogState | null;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (reason: { code: string; note: string }) => void;
}) {
  return (
    <ReasonCodeDialog
      open={state !== null}
      title={state?.title ?? "Confirm action"}
      confirmLabel={state?.confirmLabel ?? "Confirm"}
      description="The reason and code are written to the audit log."
      options={state?.options ?? []}
      onCancel={onCancel}
      onConfirm={(reason) => {
        if (!pending) onConfirm(reason);
      }}
    />
  );
}

/** Admin dashboard: range-scoped counts and money totals from one staff RPC. */
export function AdminDashboardStats() {
  const [range, setRange] = useState("today");
  const { data, loading, error, refresh } = useStaffData<DailyStats>("admin_daily_stats", {
    p_range: range,
  });

  const cards: { label: string; value: number; href: string; money?: boolean }[] = data
    ? [
        { label: "Users", value: data.users, href: "/admin/users" },
        { label: "Active renters", value: data.activeRenters, href: "/admin/users?status=active" },
        { label: "Active owners", value: data.activeOwners, href: "/admin/owners" },
        { label: "Live listings", value: data.liveListings, href: "/admin/listings?status=live" },
        { label: "Pending reviews", value: data.pendingReviews, href: "/admin/listings?status=pending_review" },
        { label: "Active bookings", value: data.activeBookings, href: "/admin/bookings?status=active" },
        { label: "Completed bookings", value: data.completedBookings, href: "/admin/bookings?status=completed" },
        { label: "Cancelled bookings", value: data.cancelledBookings, href: "/admin/bookings?status=cancelled" },
        { label: "Live auctions", value: data.liveAuctions, href: "/admin/auctions?status=live" },
        { label: "Open disputes", value: data.openDisputes, href: "/admin/disputes" },
        { label: "Open tickets", value: data.openTickets, href: "/admin/support" },
        { label: "Payment failures", value: data.paymentFailures, href: "/admin/transactions?status=failed" },
        { label: "GMV", value: data.gmvCents, href: "/admin/transactions", money: true },
        { label: "Revenue", value: data.revenueCents, href: "/admin/transactions", money: true },
        { label: "Refunds", value: data.refundsCents, href: "/admin/transactions", money: true },
      ]
    : [];

  return (
    <section aria-labelledby="dashboard-stats" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="dashboard-stats" className="text-title-lg text-foreground">
          Marketplace at a glance
        </h2>
        <label className="flex items-center gap-2 text-label-md text-foreground">
          Range
          <Select
            options={RANGES}
            value={range}
            onValueChange={(value) => setRange(value)}
            aria-label="Stats range"
            className="max-w-40"
          />
        </label>
      </div>
      {error ? <Banner tone="error" title={error} onDismiss={refresh} /> : null}
      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-label="Loading stats">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-24 w-full" />
          ))}
        </div>
      ) : null}
      {!loading && !error && !data ? (
        <Banner tone="info" title="No stats yet" description="Daily totals will appear once the snapshot job has run." />
      ) : null}
      {cards.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map((card) => (
            <Link
              key={card.label}
              href={card.href}
              className="rounded-lg border border-border bg-card p-4 hover:border-primary focus-visible:border-primary"
            >
              <span className="block text-body-sm text-muted-foreground">{card.label}</span>
              <span className="mt-1 block text-title-lg tabular-nums text-foreground">
                {card.money ? formatCents(card.value) : card.value.toLocaleString()}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** Admin Users: staff-facing account list; the row opens the shared customer profile. */
export function UsersView({ initialStatus = "all" }: { initialStatus?: string }) {
  const [status, setStatus] = useState(initialStatus);
  const { data, loading, error, refresh } = useStaffData<{ items: UserRow[] }>("staff_users", {
    p_query: "",
    p_status: status === "all" ? "" : status,
  });
  const [selected, setSelected] = useState<UserRow | null>(null);
  const rows = data?.items ?? [];

  const columns: DataTableColumn<UserRow>[] = [
    {
      key: "name",
      header: "User",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.name}</span>
          <span className="block text-body-sm text-muted-foreground">{row.emailMasked}</span>
        </span>
      ),
      sortValue: (row) => row.name,
    },
    { key: "contact", header: "Phone", cell: (row) => row.phoneMasked, sortValue: (row) => row.phoneMasked },
    { key: "status", header: "Status", cell: (row) => <Badge variant="secondary">{human(row.status)}</Badge>, sortValue: (row) => row.status },
    { key: "role", header: "Role", cell: (row) => human(row.role), sortValue: (row) => row.role },
    { key: "bookings", header: "Bookings", cell: (row) => row.bookings, numeric: true, sortValue: (row) => row.bookings },
    { key: "listings", header: "Listings", cell: (row) => row.listings, numeric: true, sortValue: (row) => row.listings },
    { key: "spent", header: "Spent", cell: (row) => formatCents(row.spentCents), numeric: true, sortValue: (row) => row.spentCents },
    { key: "joined", header: "Joined", cell: (row) => formatDay(row.createdAt), sortValue: (row) => row.createdAt },
  ];

  return (
    <div className="space-y-4">
      <StatusFilter
        value={status}
        rows={rows}
        label="Filter users by status"
        onChange={(value) => {
          setStatus(value);
          setSelected(null);
        }}
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.name} ${row.emailMasked} ${row.phoneMasked} ${row.status} ${row.role}`}
        searchPlaceholder="Search users or masked contacts"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No users"
        emptyDescription="Accounts appear here once people join YBuy."
      />
      <DetailPanel
        open={Boolean(selected)}
        title={selected?.name ?? "User"}
        subtitle={selected?.emailMasked}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="flex flex-wrap gap-2">
              {selected.profileRoute ? (
                <Button asChild size="sm">
                  <Link href={selected.profileRoute}>Open profile</Link>
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void navigator.clipboard?.writeText(selected.id).then(() => toast.success("User ID copied"))
                }
              >
                Copy user ID
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <Summary
              items={[
                { label: "Phone", value: selected.phoneMasked },
                { label: "Status", value: human(selected.status) },
                { label: "Role", value: human(selected.role) },
                { label: "Bookings", value: selected.bookings },
                { label: "Listings", value: selected.listings },
                { label: "Spent", value: formatCents(selected.spentCents) },
                { label: "Joined", value: formatDay(selected.createdAt) },
                { label: "Account ID", value: selected.id },
              ]}
            />
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Contact details stay masked until a logged Reveal on the customer profile.
            </p>
          </div>
        ) : null}
      </DetailPanel>
    </div>
  );
}

/** Admin Owners: earnings and payout state, with logged owner actions. */
export function OwnersView() {
  const { data, loading, error, refresh } = useStaffData<{ items: OwnerRow[] }>("staff_owners", {
    p_query: "",
  });
  const [selected, setSelected] = useState<OwnerRow | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const staffAction = useStaffAction("staff_owner_action");
  const rows = data?.items ?? [];

  async function runAction(action: string, code: string, note: string) {
    if (!selected) return;
    const result = await staffAction.run({
      p_owner: selected.id,
      p_action: action,
      p_reason: `${code}: ${note}`,
    });
    if (!result) return;
    toast.success("Owner updated.");
    setDialog(null);
    await refresh();
    setSelected(null);
  }

  const columns: DataTableColumn<OwnerRow>[] = [
    {
      key: "owner",
      header: "Owner",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.name}</span>
          <span className="block text-body-sm text-muted-foreground">{row.emailMasked}</span>
        </span>
      ),
      sortValue: (row) => row.name,
    },
    { key: "payout", header: "Payout status", cell: (row) => <Badge variant="secondary">{human(row.payoutStatus)}</Badge>, sortValue: (row) => row.payoutStatus },
    { key: "held", header: "Held", cell: (row) => formatCents(row.heldCents), numeric: true, sortValue: (row) => row.heldCents },
    { key: "listings", header: "Listings", cell: (row) => row.listings, numeric: true, sortValue: (row) => row.listings },
    { key: "rentals", header: "Rentals", cell: (row) => row.rentals, numeric: true, sortValue: (row) => row.rentals },
    { key: "earnings", header: "Earnings", cell: (row) => formatCents(row.earningsCents), numeric: true, sortValue: (row) => row.earningsCents },
    { key: "fees", header: "Fees", cell: (row) => formatCents(row.feesCents), numeric: true, sortValue: (row) => row.feesCents },
    { key: "cancellations", header: "Cancellations", cell: (row) => row.cancellations, numeric: true, sortValue: (row) => row.cancellations },
  ];

  const specs: ActionSpec[] = [
    { action: "pause", label: "Pause owner" },
    { action: "re_enable", label: "Re-enable" },
    { action: "release_cancel_review", label: "Release cancel review" },
    { action: "payout_reminder", label: "Payout reminder" },
  ];

  return (
    <div className="space-y-4">
      {staffAction.error ? <Banner tone="error" title={staffAction.error} onDismiss={staffAction.clearError} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.name} ${row.emailMasked} ${row.payoutStatus}`}
        searchPlaceholder="Search owners or masked contacts"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No owners"
        emptyDescription="Owners appear here once they publish a listing."
      />
      <DetailPanel
        open={Boolean(selected)}
        title={selected?.name ?? "Owner"}
        subtitle={selected?.emailMasked}
        onClose={() => setSelected(null)}
        actions={
          <ActionButtons
            specs={specs}
            pending={staffAction.pending}
            onPick={(spec) =>
              setDialog({
                action: spec.action,
                title: spec.label,
                confirmLabel: `Confirm ${spec.action}`,
                options: OWNER_REASONS,
              })
            }
          />
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <Summary
              items={[
                { label: "Payout status", value: human(selected.payoutStatus) },
                { label: "Held earnings", value: formatCents(selected.heldCents) },
                { label: "Listings", value: selected.listings },
                { label: "Rentals", value: selected.rentals },
                { label: "Earnings", value: formatCents(selected.earningsCents) },
                { label: "Fees", value: formatCents(selected.feesCents) },
                { label: "Cancellations", value: selected.cancellations },
                { label: "Owner ID", value: selected.id },
              ]}
            />
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Payout status comes from Stripe and is read-only. The reason is sent as one note for this action.
            </p>
          </div>
        ) : null}
      </DetailPanel>
      <ReasonDialog
        state={dialog}
        pending={staffAction.pending}
        onCancel={() => setDialog(null)}
        onConfirm={({ code, note }) => {
          if (dialog) void runAction(dialog.action, code, note);
        }}
      />
    </div>
  );
}

/** Admin Listings: review queue and all listings with moderation actions. */
export function ListingsView({ initialStatus = "all" }: { initialStatus?: string }) {
  const [status, setStatus] = useState(initialStatus);
  const [selected, setSelected] = useState<ListingRow | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const { data, loading, error, refresh } = useStaffData<{ items: ListingRow[] }>("staff_listings", {
    p_query: "",
    p_status: status === "all" ? "" : status,
  });
  const staffAction = useStaffAction("staff_listing_action");
  const rows = data?.items ?? [];

  async function runAction(action: string, code: string, note: string) {
    if (!selected) return;
    const result = await staffAction.run({
      p_listing: selected.id,
      p_action: action,
      p_reason: note,
      p_code: code,
    });
    if (!result) return;
    toast.success("Listing updated.");
    setDialog(null);
    await refresh();
    setSelected(null);
  }

  const columns: DataTableColumn<ListingRow>[] = [
    {
      key: "listing",
      header: "Listing",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.title}</span>
          <span className="block text-body-sm text-muted-foreground">{row.publicCode}</span>
        </span>
      ),
      sortValue: (row) => row.title,
    },
    { key: "owner", header: "Owner", cell: (row) => row.ownerName, sortValue: (row) => row.ownerName },
    { key: "status", header: "Status", cell: (row) => <Badge variant="secondary">{human(row.status)}</Badge>, sortValue: (row) => row.status },
    { key: "price", header: "Price", cell: (row) => formatCents(row.priceCents), numeric: true, sortValue: (row) => row.priceCents },
    { key: "review", header: "Review value", cell: (row) => formatCents(row.reviewValueCents), numeric: true, sortValue: (row) => row.reviewValueCents },
    { key: "value", header: "Item value", cell: (row) => formatCents(row.itemValueCents), numeric: true, sortValue: (row) => row.itemValueCents },
    { key: "created", header: "Created", cell: (row) => formatDay(row.createdAt), sortValue: (row) => row.createdAt },
    { key: "reason", header: "Reason", cell: (row) => row.reason ?? "—", sortValue: (row) => row.reason ?? "" },
  ];

  const specs: ActionSpec[] = [
    { action: "approve", label: "Approve", variant: "primary" },
    { action: "reject", label: "Reject", variant: "destructive" },
    { action: "suspend", label: "Suspend" },
    { action: "restore", label: "Restore" },
  ];

  return (
    <div className="space-y-4">
      <StatusFilter
        value={status}
        rows={rows}
        label="Filter listings by status"
        onChange={(value) => {
          setStatus(value);
          setSelected(null);
        }}
      />
      {staffAction.error ? <Banner tone="error" title={staffAction.error} onDismiss={staffAction.clearError} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.publicCode} ${row.title} ${row.ownerName} ${row.status} ${row.reason ?? ""}`}
        searchPlaceholder="Search listings, codes or owners"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No listings"
        emptyDescription="Listings appear here when owners submit them for review."
      />
      <DetailPanel
        open={Boolean(selected)}
        title={selected ? `${selected.publicCode} · ${selected.title}` : ""}
        subtitle={selected?.ownerName}
        onClose={() => setSelected(null)}
        actions={
          <ActionButtons
            specs={specs}
            pending={staffAction.pending}
            onPick={(spec) =>
              setDialog({ action: spec.action, title: spec.label, confirmLabel: `Confirm ${spec.action}`, options: LISTING_REASONS })
            }
          />
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <Summary
              items={[
                { label: "Status", value: human(selected.status) },
                { label: "Owner", value: selected.ownerName },
                { label: "Price", value: formatCents(selected.priceCents) },
                { label: "Review value", value: formatCents(selected.reviewValueCents) },
                { label: "Item value", value: formatCents(selected.itemValueCents) },
                { label: "Created", value: formatDay(selected.createdAt) },
                { label: "Review reason", value: selected.reason ?? "—" },
                { label: "Listing ID", value: selected.id },
              ]}
            />
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Rejection reasons are shown to the owner. Values and prices are set by the platform rules, not edited here.
            </p>
          </div>
        ) : null}
      </DetailPanel>
      <ReasonDialog
        state={dialog}
        pending={staffAction.pending}
        onCancel={() => setDialog(null)}
        onConfirm={({ code, note }) => {
          if (dialog) void runAction(dialog.action, code, note);
        }}
      />
    </div>
  );
}

/** Admin Bookings: handoff, cancellation and dispute entry points. */
export function BookingsView({ initialStatus = "all" }: { initialStatus?: string }) {
  const [status, setStatus] = useState(initialStatus);
  const [selected, setSelected] = useState<BookingRow | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [noShowSide, setNoShowSide] = useState("renter");
  const [pickupAt, setPickupAt] = useState("");
  const [pickupLocation, setPickupLocation] = useState("");
  const { data, loading, error, refresh } = useStaffData<{ items: BookingRow[] }>("staff_bookings", {
    p_query: "",
    p_status: status === "all" ? "" : status,
  });
  const staffAction = useStaffAction("staff_booking_action");
  const rows = data?.items ?? [];

  async function runAction(action: string, code: string, note: string) {
    if (!selected) return;
    let payload: Record<string, unknown> = {};
    if (action === "no_show") payload = { side: noShowSide };
    if (action === "move_pickup") {
      const timestamp = Date.parse(pickupAt);
      payload = {
        ...(Number.isNaN(timestamp) ? {} : { pickupAt: new Date(timestamp).toISOString() }),
        ...(pickupLocation.trim() ? { location: pickupLocation.trim() } : {}),
      };
    }
    const result = await staffAction.run({
      p_booking: selected.id,
      p_action: action,
      p_reason: note,
      p_code: code,
      p_payload: payload,
    });
    if (!result) return;
    toast.success("Booking updated.");
    setDialog(null);
    await refresh();
    setSelected(null);
  }

  function pick(spec: ActionSpec) {
    if (spec.action === "move_pickup" && !pickupAt) return;
    setDialog({ action: spec.action, title: spec.label, confirmLabel: `Confirm ${spec.action}`, options: BOOKING_REASONS });
  }

  const columns: DataTableColumn<BookingRow>[] = [
    {
      key: "booking",
      header: "Booking",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.publicCode}</span>
          <span className="block text-body-sm text-muted-foreground">{row.listingTitle}</span>
        </span>
      ),
      sortValue: (row) => row.publicCode,
    },
    { key: "renter", header: "Renter", cell: (row) => row.renterName, sortValue: (row) => row.renterName },
    { key: "owner", header: "Owner", cell: (row) => row.ownerName, sortValue: (row) => row.ownerName },
    { key: "status", header: "Status", cell: (row) => <Badge variant="secondary">{human(row.status)}</Badge>, sortValue: (row) => row.status },
    { key: "total", header: "Total", cell: (row) => formatCents(row.totalCents), numeric: true, sortValue: (row) => row.totalCents },
    { key: "hold", header: "Owner hold", cell: (row) => formatCents(row.holdCents), numeric: true, sortValue: (row) => row.holdCents },
    { key: "start", header: "Start", cell: (row) => formatDay(row.startDate), sortValue: (row) => row.startDate },
    { key: "terms", header: "Terms", cell: (row) => row.termsVersion, sortValue: (row) => row.termsVersion },
  ];

  const specs: ActionSpec[] = [
    { action: "cancel", label: "Cancel booking", variant: "destructive" },
    { action: "no_show", label: "Mark no-show" },
    { action: "move_pickup", label: "Move pickup" },
    { action: "open_dispute", label: "Open dispute" },
  ];

  return (
    <div className="space-y-4">
      <StatusFilter
        value={status}
        rows={rows}
        label="Filter bookings by status"
        onChange={(value) => {
          setStatus(value);
          setSelected(null);
        }}
      />
      {staffAction.error ? <Banner tone="error" title={staffAction.error} onDismiss={staffAction.clearError} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.publicCode} ${row.listingTitle} ${row.renterName} ${row.ownerName} ${row.status}`}
        searchPlaceholder="Search bookings, codes or people"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No bookings"
        emptyDescription="Bookings appear here when renters confirm a rental."
      />
      <DetailPanel
        open={Boolean(selected)}
        title={selected ? `${selected.publicCode} · ${selected.listingTitle}` : ""}
        subtitle={`${selected?.renterName ?? ""} → ${selected?.ownerName ?? ""}`}
        onClose={() => setSelected(null)}
        actions={<ActionButtons specs={specs} pending={staffAction.pending} onPick={pick} />}
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <Summary
              items={[
                { label: "Status", value: human(selected.status) },
                { label: "Renter", value: selected.renterName },
                { label: "Owner", value: selected.ownerName },
                { label: "Total", value: formatCents(selected.totalCents) },
                { label: "Owner hold", value: formatCents(selected.holdCents) },
                { label: "Start", value: formatDay(selected.startDate) },
                { label: "Agreement version", value: selected.termsVersion },
                { label: "Booking ID", value: selected.id },
              ]}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-2">
                <span className="text-label-md text-muted-foreground">No-show side</span>
                <Select
                  options={[
                    { value: "renter", label: "Renter" },
                    { value: "owner", label: "Owner" },
                  ]}
                  value={noShowSide}
                  onValueChange={setNoShowSide}
                  aria-label="No-show side"
                />
              </label>
              <label className="grid gap-2">
                <span className="text-label-md text-muted-foreground">New pickup time</span>
                <Input
                  type="datetime-local"
                  value={pickupAt}
                  onChange={(event) => setPickupAt(event.target.value)}
                  aria-label="New pickup time"
                />
              </label>
            </div>
            <label className="grid gap-2">
              <span className="text-label-md text-muted-foreground">New pickup location</span>
              <Input
                value={pickupLocation}
                onChange={(event) => setPickupLocation(event.target.value)}
                aria-label="New pickup location"
                placeholder="Optional meeting point"
              />
            </label>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Move pickup needs a new time. Each action needs a reason code and a note, and is recorded in the audit log.
            </p>
          </div>
        ) : null}
      </DetailPanel>
      <ReasonDialog
        state={dialog}
        pending={staffAction.pending}
        onCancel={() => setDialog(null)}
        onConfirm={({ code, note }) => {
          if (dialog) void runAction(dialog.action, code, note);
        }}
      />
    </div>
  );
}

/** Admin Auctions: live and past bidding with rule snapshots. */
export function AuctionsView({ initialStatus = "all" }: { initialStatus?: string }) {
  const [status, setStatus] = useState(initialStatus);
  const [selected, setSelected] = useState<AuctionRow | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const { data, loading, error, refresh } = useStaffData<{ items: AuctionRow[] }>("staff_auctions", {
    p_query: "",
    p_status: status === "all" ? "" : status,
  });
  const staffAction = useStaffAction("staff_auction_action");
  const rows = data?.items ?? [];

  async function runAction(action: string, code: string, note: string) {
    if (!selected) return;
    const result = await staffAction.run({
      p_auction: selected.id,
      p_action: action,
      p_reason: note,
      p_code: code,
    });
    if (!result) return;
    toast.success("Auction updated.");
    setDialog(null);
    await refresh();
    setSelected(null);
  }

  const columns: DataTableColumn<AuctionRow>[] = [
    {
      key: "auction",
      header: "Auction",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.listingTitle}</span>
          <span className="block text-body-sm text-muted-foreground">{row.publicCode}</span>
        </span>
      ),
      sortValue: (row) => row.listingTitle,
    },
    { key: "status", header: "Status", cell: (row) => <Badge variant="secondary">{human(row.status)}</Badge>, sortValue: (row) => row.status },
    { key: "floor", header: "Floor", cell: (row) => formatCents(row.floorCents), numeric: true, sortValue: (row) => row.floorCents },
    { key: "cap", header: "Cap", cell: (row) => formatCents(row.capCents), numeric: true, sortValue: (row) => row.capCents },
    { key: "current", header: "Current bid", cell: (row) => (row.currentBidCents === null ? "—" : formatCents(row.currentBidCents)), numeric: true, sortValue: (row) => row.currentBidCents ?? 0 },
    { key: "bids", header: "Bids", cell: (row) => row.bids, numeric: true, sortValue: (row) => row.bids },
    { key: "ends", header: "Ends", cell: (row) => formatMoment(row.endsAt), sortValue: (row) => row.endsAt },
    { key: "rules", header: "Rules", cell: (row) => row.ruleVersion, sortValue: (row) => row.ruleVersion },
  ];

  const specs: ActionSpec[] = [
    { action: "pause", label: "Pause" },
    { action: "resume", label: "Resume" },
    { action: "cancel", label: "Cancel", variant: "destructive" },
    { action: "offer", label: "Offer to next bidder" },
    { action: "flag", label: "Flag" },
  ];

  return (
    <div className="space-y-4">
      <StatusFilter
        value={status}
        rows={rows}
        label="Filter auctions by status"
        onChange={(value) => {
          setStatus(value);
          setSelected(null);
        }}
      />
      {staffAction.error ? <Banner tone="error" title={staffAction.error} onDismiss={staffAction.clearError} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.publicCode} ${row.listingTitle} ${row.status} ${row.ruleVersion}`}
        searchPlaceholder="Search auctions or listings"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No auctions"
        emptyDescription="Auctions appear here when an owner opens bidding on a live listing."
      />
      <DetailPanel
        open={Boolean(selected)}
        title={selected ? `${selected.publicCode} · ${selected.listingTitle}` : ""}
        subtitle={selected ? `Ends ${formatMoment(selected.endsAt)}` : undefined}
        onClose={() => setSelected(null)}
        actions={
          <ActionButtons
            specs={specs}
            pending={staffAction.pending}
            onPick={(spec) =>
              setDialog({ action: spec.action, title: spec.label, confirmLabel: `Confirm ${spec.action}`, options: AUCTION_REASONS })
            }
          />
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <Summary
              items={[
                { label: "Status", value: human(selected.status) },
                { label: "Floor", value: formatCents(selected.floorCents) },
                { label: "Cap", value: formatCents(selected.capCents) },
                { label: "Current bid", value: selected.currentBidCents === null ? "—" : formatCents(selected.currentBidCents) },
                { label: "Bids", value: selected.bids },
                { label: "Ends", value: formatMoment(selected.endsAt) },
                { label: "Rule version", value: selected.ruleVersion },
                { label: "Auction ID", value: selected.id },
              ]}
            />
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Running auctions keep their rule snapshot. Bidder names are visible to staff only.
            </p>
          </div>
        ) : null}
      </DetailPanel>
      <ReasonDialog
        state={dialog}
        pending={staffAction.pending}
        onCancel={() => setDialog(null)}
        onConfirm={({ code, note }) => {
          if (dialog) void runAction(dialog.action, code, note);
        }}
      />
    </div>
  );
}
