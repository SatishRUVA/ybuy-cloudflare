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
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { formatCents } from "@/lib/search/format";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog, type ReasonOption } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type RewardUser = {
  userId: string;
  name: string | null;
  emailMasked: string | null;
  points: number;
  heldPoints: number;
  lifetimePoints: number;
  referrals: number;
  lastActivity: string | null;
  status: string;
  profileRoute: string | null;
};

type Campaign = {
  id: string;
  name: string;
  points: number;
  costCents: number;
  startsAt: string | null;
  endsAt: string | null;
  status: string;
};

type RewardSummary = {
  pointsIssued: number;
  pointsRedeemed: number;
  redemptions: number;
  abuseHolds: number;
};

type RewardsData = {
  items: RewardUser[];
  campaigns: Campaign[];
  summary: RewardSummary;
};

/** Config RPC shape varies by group; keep the row permissive and read only what exists. */
type ConfigRow = {
  key?: string;
  name?: string;
  label?: string;
  value?: unknown;
  currentValue?: unknown;
  description?: string;
};

type FlagRow = {
  key: string;
  enabled?: boolean;
  emergencyOff?: boolean;
  rolloutPercent?: number;
};

const HOLD_REASONS: ReasonOption[] = [
  { value: "suspicious_activity", label: "Suspicious activity" },
  { value: "duplicate_account", label: "Duplicate account" },
  { value: "chargeback", label: "Chargeback or refund" },
  { value: "other", label: "Other" },
];

const AWARD_REASONS: ReasonOption[] = [
  { value: "campaign", label: "Campaign reward" },
  { value: "support_adjustment", label: "Support adjustment" },
  { value: "referral", label: "Referral bonus" },
  { value: "other", label: "Other" },
];

const CONFIG_REASONS: ReasonOption[] = [
  { value: "policy_update", label: "Policy update" },
  { value: "promotion", label: "Promotion" },
  { value: "correction", label: "Correction" },
  { value: "other", label: "Other" },
];

const SCENARIOS: ReasonOption[] = [
  { value: "booking", label: "Booking" },
  { value: "signup", label: "Sign-up bonus" },
  { value: "referral", label: "Referral bonus" },
  { value: "campaign", label: "Campaign" },
];

const pointsFormat = new Intl.NumberFormat("en-US");

function formatPoints(points: number): string {
  return pointsFormat.format(points);
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

function asRows<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["items", "rows", "flags", "data"]) {
      if (Array.isArray(record[key])) return record[key] as T[];
    }
  }
  return [];
}

function asFlagRows(data: unknown): FlagRow[] {
  return asRows<Record<string, unknown>>(data).map((row) => ({
    key: String(row.key ?? ""),
    enabled: Boolean(row.enabled),
    emergencyOff: Boolean(row.emergencyOff),
    rolloutPercent: Number(row.rolloutPercent ?? row.rollout ?? 100),
  }));
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function configKey(row: ConfigRow): string {
  return String(row.key ?? row.name ?? row.label ?? "");
}

function configValue(row: ConfigRow | undefined): unknown {
  if (!row) return undefined;
  return row.value !== undefined ? row.value : row.currentValue;
}

/** Finds a config row by any of its likely key spellings (snake, camel or display label). */
function findConfig(rows: ConfigRow[], ...tokens: string[]): ConfigRow | undefined {
  const wanted = tokens.map(normalizeKey);
  return rows.find((row) => {
    const key = normalizeKey(configKey(row));
    return wanted.some((token) => token.length > 3 && (key === token || key.includes(token)));
  });
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["value", "points", "cents", "amount"]) {
      const nested = numeric(record[key]);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function configNumber(rows: ConfigRow[], ...tokens: string[]): number | null {
  return numeric(configValue(findConfig(rows, ...tokens)));
}

function displayValue(row: ConfigRow): string {
  const value = configValue(row);
  if (value === undefined || value === null) return "—";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function parseConfigValue(row: ConfigRow, input: string): unknown {
  const current = configValue(row);
  if (typeof current === "boolean") {
    return ["true", "1", "on", "yes"].includes(input.trim().toLowerCase());
  }
  if (typeof current === "number") return Number(input);
  if (current && typeof current === "object") {
    try {
      return JSON.parse(input) as unknown;
    } catch {
      return input;
    }
  }
  return input;
}

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-label-md text-muted-foreground">{label}</p>
      <p className="mt-1 text-title-lg tabular-nums text-foreground">{value}</p>
      {hint ? <p className="mt-1 text-body-sm text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Admin workspace: inspect points activity, campaigns and holds. Redemption stays customer-side. */
export function PromotionsView() {
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query, 250);
  const [selected, setSelected] = useState<RewardUser | null>(null);
  const [reasonFor, setReasonFor] = useState<"hold" | "award" | null>(null);
  const [holdPoints, setHoldPoints] = useState("");
  const [awardPoints, setAwardPoints] = useState("");
  const [awardCampaign, setAwardCampaign] = useState("");

  const { data, loading, error, refresh } = useStaffData<RewardsData>("staff_rewards", {
    p_query: search,
  });
  const { data: configData } = useStaffData<ConfigRow[]>("staff_config_rows", {
    p_group: "rewards",
  });
  const hold = useStaffAction<{ ok: boolean; heldPoints: number }>("staff_reward_hold");
  const award = useStaffAction<{ ok: boolean; balance: number }>("reward_award");

  const rows = data?.items ?? [];
  const campaigns = data?.campaigns ?? [];
  const summary = data?.summary;
  const configRows = asRows<ConfigRow>(configData);
  const value100Cents = configNumber(
    configRows,
    "valueof100points",
    "pointvaluecents",
    "pointsvaluecents",
    "redemptionvalue",
  );
  const examplePoints = campaigns[0]?.points ?? 100;
  const exampleCost =
    value100Cents === null ? null : Math.round((examplePoints / 100) * value100Cents);

  const holdAmount = Number(holdPoints);
  const awardAmount = Number(awardPoints);
  const canHold = selected !== null && Number.isInteger(holdAmount) && holdAmount > 0;
  const canAward = selected !== null && Number.isInteger(awardAmount) && awardAmount > 0;
  const campaignOptions = [
    { value: "", label: "No campaign" },
    ...campaigns.map((campaign) => ({
      value: campaign.id,
      label: `${campaign.name} · ${formatPoints(campaign.points)} points`,
    })),
  ];

  const columns: DataTableColumn<RewardUser>[] = [
    {
      key: "member",
      header: "Member",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.name ?? "Unnamed member"}</span>
          <span className="block text-body-sm text-muted-foreground">{row.emailMasked ?? "—"}</span>
        </span>
      ),
      sortValue: (row) => row.name ?? "",
    },
    {
      key: "points",
      header: "Available",
      cell: (row) => formatPoints(row.points),
      numeric: true,
      sortValue: (row) => row.points,
    },
    {
      key: "held",
      header: "Held",
      cell: (row) => formatPoints(row.heldPoints),
      numeric: true,
      sortValue: (row) => row.heldPoints,
    },
    {
      key: "lifetime",
      header: "Lifetime",
      cell: (row) => formatPoints(row.lifetimePoints),
      numeric: true,
      sortValue: (row) => row.lifetimePoints,
    },
    {
      key: "referrals",
      header: "Referrals",
      cell: (row) => formatPoints(row.referrals),
      numeric: true,
      sortValue: (row) => row.referrals,
    },
    {
      key: "activity",
      header: "Last activity",
      cell: (row) => formatDate(row.lastActivity),
      sortValue: (row) => row.lastActivity ?? "",
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.status,
    },
  ];

  const campaignColumns: DataTableColumn<Campaign>[] = [
    {
      key: "name",
      header: "Campaign",
      cell: (row) => <span className="font-medium text-foreground">{row.name}</span>,
      sortValue: (row) => row.name,
    },
    {
      key: "points",
      header: "Points",
      cell: (row) => formatPoints(row.points),
      numeric: true,
      sortValue: (row) => row.points,
    },
    {
      key: "cost",
      header: "Cost",
      cell: (row) => formatCents(row.costCents),
      numeric: true,
      sortValue: (row) => row.costCents,
    },
    {
      key: "starts",
      header: "Starts",
      cell: (row) => formatDate(row.startsAt),
      sortValue: (row) => row.startsAt ?? "",
    },
    {
      key: "ends",
      header: "Ends",
      cell: (row) => formatDate(row.endsAt),
      sortValue: (row) => row.endsAt ?? "",
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.status,
    },
  ];

  function openMember(row: RewardUser) {
    setSelected(row);
    setHoldPoints("");
    setAwardPoints("");
    setAwardCampaign(campaigns[0]?.id ?? "");
  }

  async function confirmHold(reason: { code: string; note: string }) {
    if (!selected) return;
    const result = await hold.run({
      p_user: selected.userId,
      p_points: holdAmount,
      p_reason: reason.note,
      p_code: reason.code,
    });
    if (!result) return;
    toast.success(`${formatPoints(holdAmount)} points held for review.`);
    setReasonFor(null);
    setSelected(null);
    await refresh();
  }

  async function confirmAward(reason: { code: string; note: string }) {
    if (!selected) return;
    const result = await award.run({
      p_user: selected.userId,
      p_points: awardAmount,
      p_reason: `${reason.code ? `${reason.code}: ` : ""}${reason.note}`,
      p_campaign: awardCampaign,
    });
    if (!result) return;
    toast.success(`${formatPoints(awardAmount)} points awarded.`);
    setReasonFor(null);
    setSelected(null);
    await refresh();
  }

  return (
    <div className="space-y-6">
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-title-md text-foreground">Referral summary</h2>
            <p className="mt-1 text-body-sm text-muted-foreground">
              Server totals and the current member view. Points and holds are never edited here.
            </p>
          </div>
          <label className="flex w-full max-w-xs flex-col gap-2 text-label-md text-foreground">
            Search members
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name, email or status"
              aria-label="Search members"
            />
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <StatCard label="Points issued" value={formatPoints(summary?.pointsIssued ?? 0)} />
          <StatCard label="Points redeemed" value={formatPoints(summary?.pointsRedeemed ?? 0)} />
          <StatCard label="Redemptions" value={formatPoints(summary?.redemptions ?? 0)} />
          <StatCard label="Abuse holds" value={formatPoints(summary?.abuseHolds ?? 0)} />
          <StatCard
            label="Referrals"
            value={formatPoints(rows.reduce((total, row) => total + row.referrals, 0))}
            hint="Across the members shown"
          />
        </div>
      </section>

      {hold.error ? <Banner tone="error" title={hold.error} /> : null}
      {award.error ? <Banner tone="error" title={award.error} /> : null}

      <section className="space-y-3">
        <h2 className="text-title-md text-foreground">Points activity</h2>
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(row) => row.userId}
          searchText={(row) => `${row.name ?? ""} ${row.emailMasked ?? ""} ${row.status}`}
          searchPlaceholder="Filter activity"
          filter={{ label: "Filter by status", value: (row) => row.status }}
          loading={loading}
          error={error}
          onRetry={() => void refresh()}
          onRowClick={openMember}
          emptyTitle="No rewards activity"
          emptyDescription="Points, referrals and holds appear here once rewards are live."
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-title-md text-foreground">Campaigns</h2>
        <DataTable
          rows={campaigns}
          columns={campaignColumns}
          rowKey={(row) => row.id}
          searchText={(row) => row.name}
          searchPlaceholder="Search campaigns"
          filter={{ label: "Filter by status", value: (row) => row.status }}
          loading={loading}
          error={error}
          onRetry={() => void refresh()}
          emptyTitle="No campaigns"
          emptyDescription="Scheduled and ended reward campaigns appear here."
        />
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-md text-foreground">Customer redemption (read-only example)</h2>
        <p className="mt-2 text-body-md text-muted-foreground">
          Members redeem their own points on the site. Staff never run a redemption; this preview
          only shows the customer-side value of {formatPoints(examplePoints)} points.
        </p>
        <p className="mt-2 text-title-lg tabular-nums text-foreground">
          {exampleCost === null ? "Rate not configured" : formatCents(exampleCost)}
        </p>
      </section>

      <DetailPanel
        open={selected !== null}
        title={selected ? (selected.name ?? "Unnamed member") : ""}
        subtitle={selected ? (selected.emailMasked ?? "Contact hidden") : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected ? (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-2 text-label-md text-foreground">
                  Points to hold
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    value={holdPoints}
                    onChange={(event) => setHoldPoints(event.target.value)}
                    aria-label="Points to hold"
                  />
                </label>
                <label className="grid gap-2 text-label-md text-foreground">
                  Points to award
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    value={awardPoints}
                    onChange={(event) => setAwardPoints(event.target.value)}
                    aria-label="Points to award"
                  />
                </label>
              </div>
              <label className="grid gap-2 text-label-md text-foreground">
                Campaign
                <Select
                  options={campaignOptions}
                  value={awardCampaign}
                  onValueChange={setAwardCampaign}
                  aria-label="Award campaign"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={!canHold || hold.pending}
                  onClick={() => setReasonFor("hold")}
                >
                  Hold points
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canAward || award.pending}
                  onClick={() => setReasonFor("award")}
                >
                  Award points
                </Button>
                {selected.profileRoute ? (
                  <Button asChild variant="link" size="sm">
                    <Link href={selected.profileRoute}>Open profile</Link>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null
        }
      >
        {selected ? (
          <div className="space-y-4 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="text-body-sm text-muted-foreground">Available</dt>
                <dd className="tabular-nums">{formatPoints(selected.points)}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Held</dt>
                <dd className="tabular-nums">{formatPoints(selected.heldPoints)}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Lifetime</dt>
                <dd className="tabular-nums">{formatPoints(selected.lifetimePoints)}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Referrals</dt>
                <dd className="tabular-nums">{formatPoints(selected.referrals)}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Last activity</dt>
                <dd>{formatDate(selected.lastActivity)}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Status</dt>
                <dd>{selected.status.replaceAll("_", " ")}</dd>
              </div>
            </dl>
            <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
              Holding points does not remove them. The reason and code are written to the audit log;
              awarding points is also recorded server-side.
            </p>
          </div>
        ) : null}
      </DetailPanel>

      <ReasonCodeDialog
        open={reasonFor !== null}
        title={reasonFor === "hold" ? "Hold suspicious points" : "Award points"}
        description="The reason, code and amount are recorded with your staff account."
        confirmLabel={reasonFor === "hold" ? "Confirm hold" : "Confirm award"}
        requireCode={false}
        options={reasonFor === "hold" ? HOLD_REASONS : AWARD_REASONS}
        onCancel={() => setReasonFor(null)}
        onConfirm={(reason) => {
          if (reasonFor === "hold") void confirmHold(reason);
          else void confirmAward(reason);
        }}
      />
    </div>
  );
}

/** Super Admin view: read the rewards rule values and make a logged, reasoned change. */
export function RewardsControlView() {
  const [selectedConfig, setSelectedConfig] = useState<ConfigRow | null>(null);
  const [newValue, setNewValue] = useState("");
  const [reasonOpen, setReasonOpen] = useState(false);
  const [scenario, setScenario] = useState("booking");
  const [exampleAmount, setExampleAmount] = useState("120");
  const [campaignId, setCampaignId] = useState("");

  const { data, loading, error, refresh } = useStaffData<ConfigRow[]>("staff_config_rows", {
    p_group: "rewards",
  });
  const { data: rewardsData } = useStaffData<RewardsData>("staff_rewards", { p_query: "" });
  const { data: flagData } = useStaffData<unknown>("flag_list");
  const change = useStaffAction<{ ok: boolean; status?: string }>("config_set");

  const configRows = asRows<ConfigRow>(data);
  const campaigns = rewardsData?.campaigns ?? [];
  const flag = asFlagRows(flagData).find(
    (row) => normalizeKey(row.key) === "rewardsenabled",
  );
  const flagOn = flag
    ? flag.enabled === true &&
      flag.emergencyOff !== true &&
      (flag.rolloutPercent === undefined || flag.rolloutPercent >= 100)
    : null;

  const parsedValue = selectedConfig ? parseConfigValue(selectedConfig, newValue) : undefined;
  const valueValid =
    newValue.trim() !== "" &&
    (typeof parsedValue !== "number" || Number.isFinite(parsedValue));

  const columns: DataTableColumn<ConfigRow>[] = [
    {
      key: "key",
      header: "Rule",
      cell: (row) => (
        <span>
          <span className="block font-medium text-foreground">{row.label ?? configKey(row)}</span>
          <span className="block text-body-sm text-muted-foreground">{configKey(row)}</span>
        </span>
      ),
      sortValue: (row) => configKey(row),
    },
    {
      key: "value",
      header: "Current value",
      cell: (row) => <span className="tabular-nums">{displayValue(row)}</span>,
    },
    {
      key: "description",
      header: "Meaning",
      cell: (row) => row.description ?? "—",
      sortValue: (row) => row.description ?? "",
    },
  ];

  const campaignColumns: DataTableColumn<Campaign>[] = [
    {
      key: "name",
      header: "Campaign",
      cell: (row) => <span className="font-medium text-foreground">{row.name}</span>,
      sortValue: (row) => row.name,
    },
    {
      key: "points",
      header: "Points",
      cell: (row) => formatPoints(row.points),
      numeric: true,
      sortValue: (row) => row.points,
    },
    {
      key: "cost",
      header: "Cost",
      cell: (row) => formatCents(row.costCents),
      numeric: true,
      sortValue: (row) => row.costCents,
    },
    {
      key: "window",
      header: "Live window",
      cell: (row) => `${formatDate(row.startsAt)} → ${formatDate(row.endsAt)}`,
      sortValue: (row) => row.startsAt ?? "",
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant="secondary">{row.status.replaceAll("_", " ")}</Badge>,
      sortValue: (row) => row.status,
    },
  ];

  function selectConfig(row: ConfigRow) {
    setSelectedConfig(row);
    setNewValue(displayValue(row) === "—" ? "" : displayValue(row));
    setReasonOpen(false);
  }

  async function confirmChange(reason: { code: string; note: string }) {
    if (!selectedConfig || !valueValid) return;
    const result = await change.run({
      p_key: configKey(selectedConfig),
      p_value: parsedValue,
      p_reason: `${reason.code ? `${reason.code}: ` : ""}${reason.note}`,
    });
    if (!result) return;
    toast.success("Rewards rule updated.");
    setReasonOpen(false);
    setSelectedConfig(null);
    await refresh();
  }

  const pointsPerDollar =
    configNumber(configRows, "pointsperdollar", "earnrate", "rewardrate") ?? 0;
  const multiplier = configNumber(configRows, "multiplier") ?? 1;
  const signupBonus = configNumber(configRows, "signupbonus", "welcomebonus") ?? 0;
  const referralBonus = configNumber(configRows, "referralbonus") ?? 0;
  const monthlyCap = configNumber(configRows, "monthlycap", "cap");
  const expiryDays = configNumber(configRows, "expirydays", "expiry");
  const value100Cents = configNumber(
    configRows,
    "valueof100points",
    "pointvaluecents",
    "pointsvaluecents",
    "redemptionvalue",
  );
  const chosenCampaign = campaigns.find((row) => row.id === campaignId) ?? campaigns[0];
  const amount = Number(exampleAmount);
  let examplePoints =
    scenario === "booking"
      ? Number.isFinite(amount)
        ? Math.max(0, Math.floor(amount * pointsPerDollar * multiplier))
        : 0
      : scenario === "signup"
        ? signupBonus
        : scenario === "referral"
          ? referralBonus
          : (chosenCampaign?.points ?? 0);
  if (monthlyCap !== null && scenario !== "campaign") {
    examplePoints = Math.min(examplePoints, monthlyCap);
  }
  const exampleCash =
    value100Cents === null ? null : Math.round((examplePoints / 100) * value100Cents);

  return (
    <div className="space-y-6">
      <Banner
        tone={flagOn === null ? "info" : flagOn ? "success" : "warning"}
        title={`rewards_enabled is ${flagOn === null ? "unknown" : flagOn ? "on" : "off"}`}
        description="The flag is managed in Feature flags. This page only reports its status."
        action={
          <Button asChild variant="secondary" size="sm">
            <Link href="/control/flags">Open Feature flags</Link>
          </Button>
        }
      />

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-title-md text-foreground">Rewards rules</h2>
            <p className="mt-1 text-body-sm text-muted-foreground">
              Current values from the rewards config group. Scheduling, history and revert live in
              Platform configuration.
            </p>
          </div>
          <Button asChild variant="secondary" size="sm">
            <Link href="/control/config">Open platform configuration</Link>
          </Button>
        </div>
        {change.error ? <Banner tone="error" title={change.error} /> : null}
        <DataTable
          rows={configRows}
          columns={columns}
          rowKey={(row) => configKey(row)}
          searchText={(row) => `${configKey(row)} ${row.label ?? ""} ${row.description ?? ""}`}
          searchPlaceholder="Search rewards rules"
          loading={loading}
          error={error}
          onRetry={() => void refresh()}
          onRowClick={selectConfig}
          emptyTitle="No rewards rules"
          emptyDescription="Add the rewards config group in Platform configuration."
        />
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-md text-foreground">Live example</h2>
        <p className="mt-1 text-body-sm text-muted-foreground">
          A preview from the current rules. Nothing is written to a member balance.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid min-w-48 gap-2 text-label-md text-foreground">
            Scenario
            <Select
              options={SCENARIOS}
              value={scenario}
              onValueChange={setScenario}
              aria-label="Example scenario"
            />
          </label>
          {scenario === "booking" ? (
            <label className="grid min-w-48 gap-2 text-label-md text-foreground">
              Example booking (USD)
              <Input
                type="number"
                min="0"
                step="0.01"
                value={exampleAmount}
                onChange={(event) => setExampleAmount(event.target.value)}
                aria-label="Example booking amount"
              />
            </label>
          ) : null}
          {scenario === "campaign" ? (
            <label className="grid min-w-56 gap-2 text-label-md text-foreground">
              Campaign
              <Select
                options={[
                  { value: "", label: "No campaigns" },
                  ...campaigns.map((row) => ({ value: row.id, label: row.name })),
                ]}
                value={chosenCampaign?.id ?? ""}
                onValueChange={setCampaignId}
                aria-label="Example campaign"
                placeholder="No campaigns"
              />
            </label>
          ) : null}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Points earned" value={formatPoints(examplePoints)} />
          <StatCard
            label="Cash value"
            value={exampleCash === null ? "Rate not configured" : formatCents(exampleCash)}
          />
          <StatCard
            label="Monthly cap"
            value={monthlyCap === null ? "Not configured" : formatPoints(monthlyCap)}
          />
          <StatCard
            label="Points expire"
            value={expiryDays === null ? "Not configured" : `${formatPoints(expiryDays)} days`}
          />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-title-md text-foreground">Campaign dates</h2>
        <DataTable
          rows={campaigns}
          columns={campaignColumns}
          rowKey={(row) => row.id}
          searchText={(row) => row.name}
          searchPlaceholder="Search campaigns"
          filter={{ label: "Filter by status", value: (row) => row.status }}
          emptyTitle="No campaigns"
          emptyDescription="Campaign windows come from the rewards service."
        />
      </section>

      <DetailPanel
        open={selectedConfig !== null}
        title={selectedConfig ? (selectedConfig.label ?? configKey(selectedConfig)) : ""}
        subtitle="Rewards configuration"
        onClose={() => setSelectedConfig(null)}
        actions={
          selectedConfig ? (
            <div className="space-y-2">
              <label className="grid gap-2 text-label-md text-foreground">
                New value
                <Textarea
                  rows={2}
                  value={newValue}
                  onChange={(event) => setNewValue(event.target.value)}
                  aria-label="New value"
                  placeholder="Enter the new value"
                />
              </label>
              <Button
                size="sm"
                disabled={!valueValid || change.pending}
                onClick={() => setReasonOpen(true)}
              >
                Change value
              </Button>
            </div>
          ) : null
        }
      >
        {selectedConfig ? (
          <div className="space-y-3 text-body-md">
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="text-body-sm text-muted-foreground">Key</dt>
                <dd className="break-all">{configKey(selectedConfig)}</dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted-foreground">Current value</dt>
                <dd className="tabular-nums">{displayValue(selectedConfig)}</dd>
              </div>
            </dl>
            {selectedConfig.description ? (
              <p className="rounded-md bg-surface-low p-3 text-muted-foreground">
                {selectedConfig.description}
              </p>
            ) : null}
          </div>
        ) : null}
      </DetailPanel>

      <ReasonCodeDialog
        open={reasonOpen}
        title="Change rewards rule"
        description="The change is validated, versioned and written to the audit log."
        confirmLabel="Confirm change"
        requireCode={false}
        options={CONFIG_REASONS}
        onCancel={() => setReasonOpen(false)}
        onConfirm={(reason) => void confirmChange(reason)}
      />
    </div>
  );
}
