"use client";

import { AdminTime } from "@/components/ui/local-time";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { formatCents } from "@/lib/search/format";
import { roleLabel } from "@/lib/staff/roles";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type ConfigRow = {
  key: string;
  value: unknown;
  version: number | string | null;
  changedBy: string | null;
  changedAt: string | null;
  group: string;
  status?: string;
  effectiveAt?: string | null;
  versionId?: string;
};

type AuditRow = {
  id: string;
  at: string;
  staffEmail: string | null;
  action: string;
  module: string;
  entityType: string | null;
  entityId: string | null;
  result: string;
  reason: string | null;
};

type FlagRow = {
  key: string;
  enabled: boolean;
  environment: string;
  rollout: number;
  rolloutExpiresAt: string | null;
  scheduledEnableAt: string | null;
  emergencyOff?: boolean;
};

type StaffRow = {
  userId: string;
  email: string;
  role: string;
  status: string;
  refundLimitCents: number;
  refundDailyLimitCents: number;
  lastSignInAt: string | null;
};

type HistoryRow = {
  id: string;
  key: string;
  value: unknown;
  previous: unknown;
  status: string;
  effectiveAt: string | null;
  reason: string;
  createdBy: string | null;
  createdAt: string;
};

type HealthRow = {
  name: string;
  status: string;
  detail: string;
  runNow?: boolean;
  /** Staff RPC to call for Run now; absent means the check cannot be run from the browser. */
  rpc?: string;
};

/** Older config RPCs return a bare array; newer staff RPCs wrap rows in `items`. */
function asRows<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items))
    return (data as { items: T[] }).items;
  return [];
}

function asFlagRow(row: Record<string, unknown>): FlagRow {
  return {
    key: String(row.key ?? ""),
    enabled: Boolean(row.enabled),
    environment: String(row.environment ?? "all"),
    rollout: Number(row.rollout ?? row.rolloutPercent ?? 100),
    rolloutExpiresAt: (row.rolloutExpiresAt ?? row.endsAt ?? null) as string | null,
    scheduledEnableAt: (row.scheduledEnableAt ?? row.startsAt ?? null) as string | null,
    emergencyOff: Boolean(row.emergencyOff),
  };
}

type ConfigAction = {
  kind: "set" | "revert" | "cancel";
  row: ConfigRow;
  value?: string;
  effectiveAt?: string | null;
};

const CONTROL_REASONS: ReasonOption[] = [
  { value: "policy_update", label: "Policy update" },
  { value: "fee_adjustment", label: "Fee adjustment" },
  { value: "correction", label: "Correction" },
  { value: "incident", label: "Incident response" },
  { value: "other", label: "Other" },
];

const APPROVAL_REASONS: ReasonOption[] = [
  { value: "approved", label: "Approved after review" },
  { value: "denied", label: "Denied after review" },
  { value: "other", label: "Other" },
];

const ENVIRONMENTS: ReasonOption[] = [
  { value: "all", label: "All environments" },
  { value: "development", label: "Development" },
  { value: "staging", label: "Staging" },
  { value: "production", label: "Production" },
];

function showValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Vault values are shown as a last-four hint only; the secret never reaches the rendered page. */
function maskValue(value: unknown): string {
  const shown = showValue(value);
  return shown.length <= 4 ? "••••" : `•••• ${shown.slice(-4)}`;
}

function parseValue(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function withReason(code: string, note: string): string {
  return code ? `${code}: ${note}` : note;
}

const dateText = (value: string | null | undefined) => <AdminTime iso={value} />;

function rowNumber(rows: ConfigRow[], key: string, fallback = 0): number {
  const row = rows.find((item) => item.key === key);
  if (!row) return fallback;
  const value =
    typeof row.value === "object" && row.value !== null
      ? (row.value as Record<string, unknown>).value ?? (row.value as Record<string, unknown>).bps
      : row.value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isScheduled(row: ConfigRow): boolean {
  if (row.status === "scheduled") return true;
  if (!row.effectiveAt) return false;
  const date = new Date(row.effectiveAt);
  return !Number.isNaN(date.getTime()) && date.getTime() > Date.now();
}

function versionOf(row: ConfigRow): string {
  return row.versionId ?? (row.version === null ? "—" : String(row.version));
}

type ConfigWorkspaceProps = {
  group?: string;
  preview?: (rows: ConfigRow[]) => ReactNode;
  maskValues?: boolean;
  emptyDescription?: string;
};

/** Shared versioned-configuration workspace used by every Admin rules screen. */
function ConfigWorkspace({
  group,
  preview,
  maskValues = false,
  emptyDescription = "Configuration rows for this area appear here.",
}: ConfigWorkspaceProps) {
  const [selectedGroup, setSelectedGroup] = useState("__all_groups__");
  const [availableGroups, setAvailableGroups] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), 300);
    return () => clearTimeout(timer);
  }, [query]);
  const { data, loading, error, refresh } = useStaffData<{ items: ConfigRow[] }>(
    "staff_config_rows",
    { p_group: group || (selectedGroup === "__all_groups__" ? null : selectedGroup), p_search: search || null },
  );
  useEffect(() => {
    if (group || !data) return;
    setAvailableGroups((previous) => {
      const next = Array.from(new Set([...previous, ...data.items.map((row) => row.group)])).sort();
      return next.length === previous.length ? previous : next;
    });
  }, [data, group]);
  const [selected, setSelected] = useState<ConfigRow | null>(null);
  const [editing, setEditing] = useState<ConfigRow | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [effectiveAt, setEffectiveAt] = useState("");
  const [action, setAction] = useState<ConfigAction | null>(null);
  const setConfig = useStaffAction("config_set");
  const revert = useStaffAction("config_revert");
  const cancel = useStaffAction("config_cancel_scheduled");
  const rows = data?.items ?? [];
  const actionError = setConfig.error ?? revert.error ?? cancel.error;

  function display(row: ConfigRow): string {
    return maskValues ? maskValue(row.value) : showValue(row.value);
  }

  function openEditor(row: ConfigRow) {
    setDraftValue(maskValues ? "" : showValue(row.value));
    setEffectiveAt("");
    setEditing(row);
  }

  async function apply(reason: { code: string; note: string }) {
    if (!action) return;
    const text = withReason(reason.code, reason.note);
    let result: unknown = null;
    if (action.kind === "set") {
      result = await setConfig.run({
        p_key: action.row.key,
        p_value: parseValue(action.value ?? ""),
        p_reason: text,
        p_effective_at: action.effectiveAt ? new Date(action.effectiveAt).toISOString() : null,
      });
    } else if (action.kind === "revert") {
      result = await revert.run({ p_id: versionOf(action.row), p_reason: text });
    } else {
      result = await cancel.run({ p_id: versionOf(action.row), p_reason: text });
    }
    if (!result) return;
    toast.success(
      action.kind === "set"
        ? "Configuration change saved."
        : action.kind === "revert"
          ? "The previous value was restored."
          : "Scheduled change cancelled.",
    );
    setAction(null);
    setSelected(null);
    await refresh();
  }

  const columns: DataTableColumn<ConfigRow>[] = [
    {
      key: "key",
      header: "Setting",
      cell: (row) => <span className="font-medium text-foreground">{row.key}</span>,
      sortValue: (row) => row.key,
    },
    {
      key: "group",
      header: "Group",
      cell: (row) => <Badge variant="secondary">{row.group}</Badge>,
      sortValue: (row) => row.group,
    },
    {
      key: "value",
      header: group ? "Current value" : "Current value (masked where sensitive)",
      cell: (row) => <span className="break-all">{display(row)}</span>,
      sortValue: (row) => display(row),
    },
    {
      key: "version",
      header: "Version",
      cell: (row) => versionOf(row),
      sortValue: (row) => versionOf(row),
    },
    {
      key: "changed",
      header: "Changed",
      cell: (row) =>
        row.changedBy ? <>{row.changedBy} · {dateText(row.changedAt)}</> : dateText(row.changedAt),
      sortValue: (row) => row.changedAt ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      {preview ? (
        <div className="rounded-lg border border-border bg-card p-4 text-body-md text-foreground">
          {preview(rows)}
        </div>
      ) : null}
      {actionError ? <Banner tone="error" title={actionError} /> : null}
      {!group ? (
        <div className="space-y-2">
          <Select
            aria-label="Load settings group"
            className="max-w-48"
            value={selectedGroup}
            onValueChange={setSelectedGroup}
            options={[
              { value: "__all_groups__", label: "All groups" },
              ...availableGroups.map((value) => ({ value, label: value })),
            ]}
          />
        </div>
      ) : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.key}
        searchText={(row) => `${row.key} ${row.group} ${display(row)}`}
        searchPlaceholder="Search settings"
        onSearchChange={setQuery}
        loading={loading && !search}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No configuration rows"
        emptyDescription={emptyDescription}
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected?.key ?? ""}
        subtitle={selected ? `${selected.group} · version ${versionOf(selected)}` : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={setConfig.pending || revert.pending || cancel.pending}
                onClick={() => openEditor(selected)}
              >
                Change value
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={revert.pending || versionOf(selected) === "—"}
                onClick={() => {
                  setAction({ kind: "revert", row: selected });
                  setSelected(null);
                }}
              >
                Revert
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={cancel.pending || !isScheduled(selected)}
                onClick={() => {
                  setAction({ kind: "cancel", row: selected });
                  setSelected(null);
                }}
              >
                Cancel scheduled
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <dl className="grid grid-cols-1 gap-4 text-body-md sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="text-body-sm text-muted-foreground">Current value</dt>
              <dd className="break-all">{display(selected)}</dd>
            </div>
            <div><dt className="text-body-sm text-muted-foreground">Group</dt><dd>{selected.group}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Version</dt><dd>{versionOf(selected)}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Changed by</dt><dd>{selected.changedBy ?? "—"}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Changed at</dt><dd>{dateText(selected.changedAt)}</dd></div>
            {isScheduled(selected) ? (
              <div className="sm:col-span-2">
                <dt className="text-body-sm text-muted-foreground">Scheduled for</dt>
                <dd>{dateText(selected.effectiveAt)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </DetailPanel>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => (!open ? setEditing(null) : undefined)}>
        <DialogContent
          title="Change configuration"
          description="The new value is validated on the server and recorded with your reason."
          footer={
            <>
              <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
              <Button
                disabled={!draftValue.trim()}
                onClick={() => {
                  if (!editing) return;
                  setAction({
                    kind: "set",
                    row: editing,
                    value: draftValue.trim(),
                    effectiveAt: effectiveAt || null,
                  });
                  setEditing(null);
                }}
              >
                Add reason
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <label className="grid gap-2 text-label-md">
              New value
              <Input
                aria-label="New value"
                value={draftValue}
                onChange={(event) => setDraftValue(event.target.value)}
                placeholder="JSON or plain text"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Effective at (optional)
              <Input
                type="datetime-local"
                aria-label="Effective at"
                value={effectiveAt}
                onChange={(event) => setEffectiveAt(event.target.value)}
              />
            </label>
            <p className="text-body-sm text-muted-foreground">
              Leave the date empty to apply now. Scheduled values can be cancelled before they apply.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {action ? (
        <ReasonCodeDialog
          open
          title={
            action.kind === "set"
              ? "Confirm configuration change"
              : action.kind === "revert"
                ? "Revert this version"
                : "Cancel this scheduled change"
          }
          description="The reason and before/after values are written to the audit log."
          confirmLabel={
            action.kind === "set" ? "Save change" : action.kind === "revert" ? "Revert" : "Cancel change"
          }
          options={CONTROL_REASONS}
          onCancel={() => setAction(null)}
          onConfirm={(reason) => void apply(reason)}
        />
      ) : null}
    </div>
  );
}

/** Approval queue backed by the approval audit module; Stripe is never called from the browser. */
export function ApprovalsView() {
  const { data, loading, error, refresh } = useStaffData<{ items: AuditRow[] }>("staff_audit", {
    p_module: "approvals",
    p_limit: 100,
  });
  const [selected, setSelected] = useState<AuditRow | null>(null);
  const [decision, setDecision] = useState<"approve" | "deny" | null>(null);
  const decide = useStaffAction("staff_decide_approval");
  const rows = data?.items ?? [];

  async function onDecide(reason: { code: string; note: string }) {
    if (!selected || !selected.entityId || !decision) return;
    const result = await decide.run({
      p_request: selected.entityId,
      p_approve: decision === "approve",
      p_reason: withReason(reason.code, reason.note),
    });
    if (!result) return;
    toast.success(decision === "approve" ? "Request approved." : "Request denied.");
    setDecision(null);
    setSelected(null);
    await refresh();
  }

  const columns: DataTableColumn<AuditRow>[] = [
    {
      key: "request",
      header: "Request",
      cell: (row) => <span className="font-medium text-foreground">{row.entityId ?? "—"}</span>,
      sortValue: (row) => row.entityId ?? "",
    },
    {
      key: "action",
      header: "Action",
      cell: (row) => row.action.replaceAll("_", " "),
      sortValue: (row) => row.action,
    },
    {
      key: "requested",
      header: "Requested by",
      cell: (row) => row.staffEmail ?? "—",
      sortValue: (row) => row.staffEmail ?? "",
    },
    {
      key: "result",
      header: "Result",
      cell: (row) => <Badge variant="secondary">{row.result}</Badge>,
      sortValue: (row) => row.result,
    },
    {
      key: "at",
      header: "Recorded",
      cell: (row) => dateText(row.at),
      sortValue: (row) => row.at,
    },
  ];

  return (
    <div className="space-y-4">
      <Banner
        tone="info"
        title="Decisions are executed by the server"
        description="Approvals are read from the approval audit module. Approving records the decision; money movement runs in the payment service, never in this page."
      />
      {decide.error ? <Banner tone="error" title={decide.error} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.entityId ?? ""} ${row.action} ${row.staffEmail ?? ""} ${row.reason ?? ""}`}
        searchPlaceholder="Search approval requests"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No approval requests"
        emptyDescription="Requests over an admin's limit appear here as they are recorded."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected ? `Request ${selected.entityId ?? "—"}` : ""}
        subtitle={selected ? <>{selected.action.replaceAll("_", " ")} · {dateText(selected.at)}</> : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={!selected.entityId || decide.pending}
                onClick={() => setDecision("approve")}
              >
                Approve
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!selected.entityId || decide.pending}
                onClick={() => setDecision("deny")}
              >
                Deny
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <dl className="grid grid-cols-1 gap-4 text-body-md sm:grid-cols-2">
            <div><dt className="text-body-sm text-muted-foreground">Request</dt><dd>{selected.entityId ?? "—"}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Result</dt><dd>{selected.result}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Requested by</dt><dd>{selected.staffEmail ?? "—"}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Entity</dt><dd>{selected.entityType ?? "—"}</dd></div>
            <div className="sm:col-span-2"><dt className="text-body-sm text-muted-foreground">Reason</dt><dd>{selected.reason ?? "—"}</dd></div>
          </dl>
        ) : null}
      </DetailPanel>

      {decision ? (
        <ReasonCodeDialog
          open
          title={decision === "approve" ? "Approve this request" : "Deny this request"}
          description="The decision is audited and the requesting admin sees the reason."
          confirmLabel={decision === "approve" ? "Approve request" : "Deny request"}
          options={APPROVAL_REASONS}
          onCancel={() => setDecision(null)}
          onConfirm={(reason) => void onDecide(reason)}
        />
      ) : null}
    </div>
  );
}

export function ConfigView() {
  return <ConfigWorkspace emptyDescription="Every platform setting appears here, grouped by area." />;
}

function FeesPreview({ rows }: { rows: ConfigRow[] }) {
  const example = 10_000;
  const renterFee = Math.round((example * rowNumber(rows, "service_fee_bps")) / 10_000);
  const ownerFee = Math.round((example * rowNumber(rows, "owner_fee_bps")) / 10_000);
  return (
    <p>
      Live example on a {formatCents(example)} rental: renter fee {formatCents(renterFee)}, owner fee{" "}
      {formatCents(ownerFee)}. Both come from configuration; the server calculates the real amounts.
    </p>
  );
}

export function FeesView() {
  return (
    <ConfigWorkspace
      group="fees"
      preview={(rows) => <FeesPreview rows={rows} />}
      emptyDescription="Fee and commission settings appear here."
    />
  );
}

export function ListingPoliciesView() {
  return (
    <div className="space-y-4">
      <Banner
        tone="info"
        title="Listing rules"
        description="Review thresholds, photo rules, open windows and per-category permissions are configuration rows. Internal value tiers are never shown to owners."
      />
      <ConfigWorkspace
        group="listing"
        emptyDescription="Listing policy settings and category rules appear here."
      />
    </div>
  );
}

function BiddingPreview({ rows }: { rows: ConfigRow[] }) {
  const daily = 1_200;
  const floor = Math.round((daily * rowNumber(rows, "bid_floor_bps")) / 10_000);
  const cap = Math.round((daily * rowNumber(rows, "bid_cap_bps")) / 10_000);
  const step = Math.max(
    Math.round((daily * rowNumber(rows, "bid_step_bps")) / 10_000),
    rowNumber(rows, "bid_step_min_cents"),
  );
  return (
    <p>
      Live example on a {formatCents(daily)}/day item: bid floor {formatCents(floor)}, Book now{" "}
      {formatCents(cap)}, minimum step {formatCents(step)}. Running auctions keep their own rule snapshot.
    </p>
  );
}

export function BiddingRulesView() {
  return (
    <ConfigWorkspace
      group="bidding"
      preview={(rows) => <BiddingPreview rows={rows} />}
      emptyDescription="Bidding rules, visibility and anti-snipe settings appear here."
    />
  );
}

export function InsuranceView() {
  return (
    <div className="space-y-4">
      <Banner
        tone="warning"
        title="Vault keys are masked"
        description="Insurer credentials live in Supabase Vault. Only the last four characters are shown here; no secret is rendered in the Control center."
      />
      <ConfigWorkspace
        group="insurance"
        maskValues
        emptyDescription="Protection plans and insurer Vault key references appear here."
      />
    </div>
  );
}

export function DeliveryView() {
  return (
    <ConfigWorkspace
      group="delivery"
      emptyDescription="Delivery windows, distance limits and area rules appear here."
    />
  );
}

export function TaxView() {
  return (
    <div className="space-y-4">
      <Banner
        tone="info"
        title="Tax rules"
        description="Jurisdiction rates and what is taxed are configuration rows. The server applies them to each booking; Stripe Tax remains a later provider option."
      />
      <ConfigWorkspace group="tax" emptyDescription="Tax jurisdiction settings appear here." />
    </div>
  );
}

function RewardsPreview({ rows }: { rows: ConfigRow[] }) {
  const pointsPerDollar = rowNumber(rows, "points_per_dollar", 100);
  const valuePer100 = pointsPerDollar > 0 ? Math.round(10_000 / pointsPerDollar) : 100;
  return (
    <p>
      Live example: 100 points = {formatCents(valuePer100)}. Campaign bonuses, multipliers, caps and
      expiry come from configuration; the ledger decides what a member can redeem.
    </p>
  );
}

export function RewardsControlView() {
  return (
    <ConfigWorkspace
      group="rewards"
      preview={(rows) => <RewardsPreview rows={rows} />}
      emptyDescription="Reward and referral campaign settings appear here."
    />
  );
}

export function FlagsView() {
  const { data, loading, error, refresh } = useStaffData<unknown>("flag_list");
  const [selected, setSelected] = useState<FlagRow | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [environment, setEnvironment] = useState("all");
  const [rollout, setRollout] = useState("100");
  const [expiresAt, setExpiresAt] = useState("");
  const [scheduledEnableAt, setScheduledEnableAt] = useState("");
  const [action, setAction] = useState<"set" | "emergency" | null>(null);
  const setFlag = useStaffAction("flag_set");
  const emergencyOff = useStaffAction("flag_emergency_off");
  const rows = asRows<Record<string, unknown>>(data).map(asFlagRow);

  function open(row: FlagRow) {
    setSelected(row);
    setEnabled(row.enabled);
    setEnvironment(row.environment);
    setRollout(String(row.rollout));
    setExpiresAt("");
    setScheduledEnableAt("");
  }

  async function apply(reason: { code: string; note: string }) {
    if (!selected || !action) return;
    const text = withReason(reason.code, reason.note);
    const result =
      action === "emergency"
        ? await emergencyOff.run({ p_key: selected.key, p_reason: text })
        : await setFlag.run({
            p_key: selected.key,
            p_enabled: enabled,
            p_reason: text,
            p_rollout_percent: Number(rollout),
            p_ends_at: expiresAt ? new Date(expiresAt).toISOString() : null,
            p_starts_at: scheduledEnableAt ? new Date(scheduledEnableAt).toISOString() : null,
            p_environment: environment,
          });
    if (!result) return;
    toast.success(action === "emergency" ? "Flag turned off immediately." : "Flag updated.");
    setAction(null);
    setSelected(null);
    await refresh();
  }

  const columns: DataTableColumn<FlagRow>[] = [
    {
      key: "key",
      header: "Flag",
      cell: (row) => <span className="font-medium text-foreground">{row.key}</span>,
      sortValue: (row) => row.key,
    },
    {
      key: "enabled",
      header: "State",
      cell: (row) => (
        <Badge variant={row.enabled ? "default" : "secondary"}>
          {row.emergencyOff ? "Emergency off" : row.enabled ? "On" : "Off"}
        </Badge>
      ),
      sortValue: (row) => row.key,
    },
    { key: "environment", header: "Environment", cell: (row) => row.environment, sortValue: (row) => row.environment },
    { key: "rollout", header: "Rollout", cell: (row) => `${row.rollout}%`, numeric: true, sortValue: (row) => row.rollout },
    {
      key: "schedule",
      header: "Schedule",
      cell: (row) =>
        row.scheduledEnableAt
          ? <>On {dateText(row.scheduledEnableAt)}</>
          : row.rolloutExpiresAt
            ? <>Ends {dateText(row.rolloutExpiresAt)}</>
            : "—",
      sortValue: (row) => row.scheduledEnableAt ?? row.rolloutExpiresAt ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      {setFlag.error || emergencyOff.error ? (
        <Banner tone="error" title={setFlag.error ?? emergencyOff.error ?? ""} />
      ) : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.key}
        searchText={(row) => `${row.key} ${row.environment}`}
        searchPlaceholder="Search flags"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={open}
        emptyTitle="No feature flags"
        emptyDescription="Flags registered in the database appear here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected?.key ?? ""}
        subtitle={selected ? `${selected.environment} · ${selected.rollout}% rollout` : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={setFlag.pending || !rollout.trim() || Number.isNaN(Number(rollout))}
                onClick={() => setAction("set")}
              >
                Save flag
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={emergencyOff.pending}
                onClick={() => setAction("emergency")}
              >
                Emergency off
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-body-sm text-muted-foreground">Enabled</dt><dd>{selected.enabled ? "Yes" : "No"}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Rollout</dt><dd>{selected.rollout}%</dd></div>
            </dl>
            <label className="grid gap-2 text-label-md">
              Enabled
              <Select
                options={[
                  { value: "true", label: "On" },
                  { value: "false", label: "Off" },
                ]}
                value={String(enabled)}
                onValueChange={(value) => setEnabled(value === "true")}
                aria-label="Flag enabled"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Environment
              <Select
                options={ENVIRONMENTS}
                value={environment}
                onValueChange={setEnvironment}
                aria-label="Flag environment"
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Rollout %
              <Input
                type="number"
                min="0"
                max="100"
                aria-label="Flag rollout"
                value={rollout}
                onChange={(event) => setRollout(event.target.value)}
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Rollout expires at
              <Input
                type="datetime-local"
                aria-label="Rollout expires at"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Scheduled enable at
              <Input
                type="datetime-local"
                aria-label="Scheduled enable at"
                value={scheduledEnableAt}
                onChange={(event) => setScheduledEnableAt(event.target.value)}
              />
            </label>
          </div>
        ) : null}
      </DetailPanel>

      {action ? (
        <ReasonCodeDialog
          open
          title={action === "emergency" ? "Turn this flag off now" : "Save flag settings"}
          description="Emergency off takes effect immediately and needs no fresh code. Other changes are audited."
          confirmLabel={action === "emergency" ? "Turn off now" : "Confirm flag"}
          options={CONTROL_REASONS}
          onCancel={() => setAction(null)}
          onConfirm={(reason) => void apply(reason)}
        />
      ) : null}
    </div>
  );
}

const STAFF_ROLE_OPTIONS = [
  { value: "agent", label: "Support agent" },
  { value: "admin", label: "Support supervisor" },
  { value: "super_admin", label: "Admin" },
] as const;
const STAFF_STATUS_OPTIONS = [
  { value: "invited", label: "Invited" },
  { value: "active", label: "Active" },
  { value: "disabled", label: "Disabled" },
] as const;

export function StaffView() {
  const { data, loading, error, refresh } = useStaffData<{ items: StaffRow[] }>("staff_staff_list");
  const [selected, setSelected] = useState<StaffRow | null>(null);
  const [role, setRole] = useState("");
  const [status, setStatus] = useState("");
  const [limit, setLimit] = useState("");
  const [daily, setDaily] = useState("");
  const [action, setAction] = useState<"access" | "limits" | null>(null);
  const setAccess = useStaffAction("staff_set_role_status");
  const setLimits = useStaffAction("staff_set_refund_limit");
  const rows = data?.items ?? [];

  function open(row: StaffRow) {
    setSelected(row);
    setRole(row.role);
    setStatus(row.status);
    setLimit((row.refundLimitCents / 100).toFixed(2));
    setDaily((row.refundDailyLimitCents / 100).toFixed(2));
  }

  async function apply(reason: { code: string; note: string }) {
    if (!selected || !action) return;
    const text = withReason(reason.code, reason.note);
    const result =
      action === "access"
        ? await setAccess.run({
            p_user: selected.userId,
            p_role: role.trim(),
            p_status: status.trim(),
            p_reason: text,
          })
        : await setLimits.run({
            p_user: selected.userId,
            p_limit: Math.round(Number(limit) * 100),
            p_daily: Math.round(Number(daily) * 100),
            p_reason: text,
          });
    if (!result) return;
    toast.success(action === "access" ? "Staff access updated." : "Refund limits updated.");
    setAction(null);
    setSelected(null);
    await refresh();
  }

  const columns: DataTableColumn<StaffRow>[] = [
    {
      key: "email",
      header: "Staff member",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.email}</span>
          <span className="block text-body-sm text-muted-foreground">{row.userId}</span>
        </span>
      ),
      sortValue: (row) => row.email,
    },
    { key: "role", header: "Role", cell: (row) => <Badge variant="secondary">{roleLabel(row.role)}</Badge>, sortValue: (row) => row.role },
    { key: "status", header: "Status", cell: (row) => <Badge variant="outline">{row.status}</Badge>, sortValue: (row) => row.status },
    {
      key: "limit",
      header: "Refund limit",
      cell: (row) => formatCents(row.refundLimitCents),
      numeric: true,
      sortValue: (row) => row.refundLimitCents,
    },
    {
      key: "daily",
      header: "Daily limit",
      cell: (row) => formatCents(row.refundDailyLimitCents),
      numeric: true,
      sortValue: (row) => row.refundDailyLimitCents,
    },
    {
      key: "signIn",
      header: "Last sign-in",
      cell: (row) => dateText(row.lastSignInAt),
      sortValue: (row) => row.lastSignInAt ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      {setAccess.error || setLimits.error ? (
        <Banner tone="error" title={setAccess.error ?? setLimits.error ?? ""} />
      ) : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.userId}
        searchText={(row) => `${row.email} ${roleLabel(row.role)} ${row.status}`}
        searchPlaceholder="Search staff"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={open}
        emptyTitle="No staff members"
        emptyDescription="Active and disabled staff accounts appear here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected?.email ?? ""}
        subtitle={selected ? `${roleLabel(selected.role)} · ${selected.status}` : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={setAccess.pending || !role.trim() || !status.trim()}
                onClick={() => setAction("access")}
              >
                Change access
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  setLimits.pending ||
                  limit.trim() === "" ||
                  daily.trim() === "" ||
                  Number.isNaN(Number(limit)) ||
                  Number.isNaN(Number(daily))
                }
                onClick={() => setAction("limits")}
              >
                Set refund limits
              </Button>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-body-sm text-muted-foreground">Last sign-in</dt><dd>{dateText(selected.lastSignInAt)}</dd></div>
              <div><dt className="text-body-sm text-muted-foreground">Current limits</dt><dd>{formatCents(selected.refundLimitCents)} / {formatCents(selected.refundDailyLimitCents)} daily</dd></div>
            </dl>
            <div className="grid gap-2 text-label-md">
              Role
              <Select aria-label="Staff role" value={role} onValueChange={setRole} options={STAFF_ROLE_OPTIONS} />
            </div>
            <div className="grid gap-2 text-label-md">
              Status
              <Select aria-label="Staff status" value={status} onValueChange={setStatus} options={STAFF_STATUS_OPTIONS} />
            </div>
            <label className="grid gap-2 text-label-md">
              Per-refund limit (USD)
              <Input
                type="number"
                min="0"
                step="0.01"
                aria-label="Per-refund limit"
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
              />
            </label>
            <label className="grid gap-2 text-label-md">
              Daily limit (USD)
              <Input
                type="number"
                min="0"
                step="0.01"
                aria-label="Daily refund limit"
                value={daily}
                onChange={(event) => setDaily(event.target.value)}
              />
            </label>
          </div>
        ) : null}
      </DetailPanel>

      {action ? (
        <ReasonCodeDialog
          open
          title={action === "access" ? "Change staff access" : "Set refund limits"}
          description="The server blocks self-changes, removing the last Admin and limits above what configuration allows. A role change resets refund limits to that role's defaults."
          confirmLabel={action === "access" ? "Update access" : "Save limits"}
          options={CONTROL_REASONS}
          onCancel={() => setAction(null)}
          onConfirm={(reason) => void apply(reason)}
        />
      ) : null}
    </div>
  );
}

export function HistoryView() {
  const [keyFilter, setKeyFilter] = useState("");
  const { data, loading, error, refresh } = useStaffData<unknown>("config_history", {
    p_key: keyFilter || null,
  });
  const [selected, setSelected] = useState<HistoryRow | null>(null);
  const [reverting, setReverting] = useState(false);
  const revert = useStaffAction("config_revert");
  const rows = asRows<HistoryRow>(data);

  async function onRevert(reason: { code: string; note: string }) {
    if (!selected) return;
    const result = await revert.run({ p_id: selected.id, p_reason: withReason(reason.code, reason.note) });
    if (!result) return;
    toast.success("A new version restores the previous value.");
    setReverting(false);
    setSelected(null);
    await refresh();
  }

  const columns: DataTableColumn<HistoryRow>[] = [
    {
      key: "key",
      header: "Setting",
      cell: (row) => <span className="font-medium text-foreground">{row.key}</span>,
      sortValue: (row) => row.key,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status}</Badge>,
      sortValue: (row) => row.status,
    },
    { key: "value", header: "Value", cell: (row) => showValue(row.value), sortValue: (row) => showValue(row.value) },
    { key: "reason", header: "Reason", cell: (row) => row.reason, sortValue: (row) => row.reason },
    { key: "created", header: "Created", cell: (row) => dateText(row.createdAt), sortValue: (row) => row.createdAt },
    {
      key: "effective",
      header: "Effective",
      cell: (row) => dateText(row.effectiveAt),
      sortValue: (row) => row.effectiveAt ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      <label className="flex max-w-sm flex-wrap items-center gap-2 text-label-md text-foreground">
        Key
        <Input
          type="search"
          aria-label="Filter history by key"
          placeholder="All keys"
          value={keyFilter}
          onChange={(event) => setKeyFilter(event.target.value)}
        />
      </label>
      {revert.error ? <Banner tone="error" title={revert.error} /> : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) => `${row.key} ${row.reason} ${row.status}`}
        searchPlaceholder="Search versions"
        filter={{ label: "Filter by key", value: (row) => row.key }}
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        onRowClick={setSelected}
        emptyTitle="No configuration versions"
        emptyDescription="Every change, schedule, cancellation and revert is recorded here."
      />

      <DetailPanel
        open={Boolean(selected)}
        title={selected?.key ?? ""}
        subtitle={selected ? <>{selected.status} · {dateText(selected.createdAt)}</> : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <Button
              size="sm"
              disabled={revert.pending || selected.previous === null || selected.previous === undefined}
              onClick={() => setReverting(true)}
            >
              Revert to previous
            </Button>
          ) : null
        }
      >
        {selected ? (
          <dl className="grid grid-cols-1 gap-4 text-body-md sm:grid-cols-2">
            <div><dt className="text-body-sm text-muted-foreground">Version</dt><dd className="break-all">{selected.id}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Status</dt><dd>{selected.status}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Value</dt><dd className="break-all">{showValue(selected.value)}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Previous</dt><dd className="break-all">{showValue(selected.previous)}</dd></div>
            <div className="sm:col-span-2"><dt className="text-body-sm text-muted-foreground">Reason</dt><dd>{selected.reason}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Created by</dt><dd>{selected.createdBy ?? "—"}</dd></div>
            <div><dt className="text-body-sm text-muted-foreground">Effective</dt><dd>{dateText(selected.effectiveAt)}</dd></div>
          </dl>
        ) : null}
      </DetailPanel>

      {reverting ? (
        <ReasonCodeDialog
          open
          title="Revert this version"
          description="A new version is created with the previous value; history is never rewritten."
          confirmLabel="Revert version"
          options={CONTROL_REASONS}
          onCancel={() => setReverting(false)}
          onConfirm={(reason) => void onRevert(reason)}
        />
      ) : null}
    </div>
  );
}

export function AuditView() {
  const [moduleFilter, setModuleFilter] = useState("");
  const { data, loading, error, refresh } = useStaffData<{ items: AuditRow[] }>("staff_audit", {
    p_module: moduleFilter || null,
    p_limit: 100,
  });
  const rows = data?.items ?? [];

  const columns: DataTableColumn<AuditRow>[] = [
    { key: "at", header: "When", cell: (row) => dateText(row.at), sortValue: (row) => row.at },
    { key: "staff", header: "Staff", cell: (row) => row.staffEmail ?? "—", sortValue: (row) => row.staffEmail ?? "" },
    { key: "action", header: "Action", cell: (row) => row.action.replaceAll("_", " "), sortValue: (row) => row.action },
    { key: "module", header: "Module", cell: (row) => <Badge variant="secondary">{row.module}</Badge>, sortValue: (row) => row.module },
    {
      key: "entity",
      header: "Entity",
      cell: (row) => `${row.entityType ?? "—"} ${row.entityId ?? ""}`.trim(),
      sortValue: (row) => row.entityId ?? "",
    },
    { key: "result", header: "Result", cell: (row) => <Badge variant="outline">{row.result}</Badge>, sortValue: (row) => row.result },
    { key: "reason", header: "Reason", cell: (row) => row.reason ?? "—", sortValue: (row) => row.reason ?? "" },
  ];

  return (
    <div className="space-y-4">
      <label className="flex max-w-sm flex-wrap items-center gap-2 text-label-md text-foreground">
        Module
        <Input
          type="search"
          aria-label="Filter audit by module"
          placeholder="All modules"
          value={moduleFilter}
          onChange={(event) => setModuleFilter(event.target.value)}
        />
      </label>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        searchText={(row) =>
          `${row.staffEmail ?? ""} ${row.action} ${row.module} ${row.entityId ?? ""} ${row.reason ?? ""}`
        }
        searchPlaceholder="Search the audit log"
        filter={{ label: "Filter by result", value: (row) => row.result }}
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        emptyTitle="No audit rows"
        emptyDescription="Staff actions and refusals are recorded here."
      />
    </div>
  );
}

function HealthRunButton({ row, onDone }: { row: HealthRow; onDone: () => void }) {
  const run = useStaffAction(row.rpc ?? "");
  const enabled = Boolean(row.runNow && row.rpc);

  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={!enabled || run.pending}
      onClick={() => {
        void run.run({}).then((result) => {
          if (!result) return;
          toast.success(`${row.name} started.`);
          onDone();
        });
      }}
    >
      Run now
    </Button>
  );
}

export function HealthView() {
  const { data, loading, error, refresh } = useStaffData<{ items: HealthRow[] }>("staff_health");
  const rows = data?.items ?? [];

  const columns: DataTableColumn<HealthRow>[] = [
    {
      key: "name",
      header: "Check",
      cell: (row) => <span className="font-medium text-foreground">{row.name}</span>,
      sortValue: (row) => row.name,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant={row.status === "ok" || row.status === "healthy" ? "default" : "secondary"}>{row.status}</Badge>,
      sortValue: (row) => row.status,
    },
    { key: "detail", header: "Detail", cell: (row) => row.detail, sortValue: (row) => row.detail },
    {
      key: "run",
      header: "Action",
      cell: (row) =>
        row.runNow ? (
          <HealthRunButton row={row} onDone={() => void refresh()} />
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <Banner
        tone="info"
        title="Scheduled and queued work"
        description="Cron jobs, webhook backlog, email queue, errors and Stripe reconciliation are read from the health RPC. Run now is enabled only for checks that expose a staff RPC."
      />
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.name}
        searchText={(row) => `${row.name} ${row.status} ${row.detail}`}
        searchPlaceholder="Search health checks"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        emptyTitle="No health checks"
        emptyDescription="Health rows from the staff service appear here."
      />
    </div>
  );
}

export function SecurityView() {
  const { data, loading, error, refresh } = useStaffData<{ items: ConfigRow[] }>("staff_config_rows", {
    p_group: "security",
  });
  const rows = data?.items ?? [];
  const summary = rows.length
    ? rows.map((row) => `${row.key}: ${showValue(row.value)}`).join(" · ")
    : "No session policy settings are configured.";

  const columns: DataTableColumn<ConfigRow>[] = [
    {
      key: "key",
      header: "Policy",
      cell: (row) => <span className="font-medium text-foreground">{row.key}</span>,
      sortValue: (row) => row.key,
    },
    { key: "value", header: "Current value", cell: (row) => showValue(row.value), sortValue: (row) => showValue(row.value) },
    { key: "version", header: "Version", cell: (row) => versionOf(row), sortValue: (row) => versionOf(row) },
    {
      key: "changed",
      header: "Changed",
      cell: (row) => (row.changedBy ? <>{row.changedBy} · {dateText(row.changedAt)}</> : dateText(row.changedAt)),
      sortValue: (row) => row.changedAt ?? "",
    },
  ];

  return (
    <div className="space-y-4">
      <Banner tone="info" title="Session policy" description={summary} />
      <div className="flex flex-wrap gap-3">
        <Button asChild variant="secondary">
          <Link href="/control/staff">Manage staff access</Link>
        </Button>
        <Button asChild variant="secondary">
          <Link href="/control/audit">Open audit log</Link>
        </Button>
      </div>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.key}
        searchText={(row) => `${row.key} ${showValue(row.value)}`}
        searchPlaceholder="Search session policies"
        loading={loading}
        error={error}
        onRetry={() => void refresh()}
        emptyTitle="No session policies"
        emptyDescription="Security configuration rows appear here."
      />
    </div>
  );
}
