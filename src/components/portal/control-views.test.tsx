// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  ApprovalsView,
  AuditView,
  BiddingRulesView,
  ConfigView,
  FeesView,
  FlagsView,
  HealthView,
  HistoryView,
  InsuranceView,
  RewardsControlView,
  SecurityView,
  StaffView,
} from "./control-views";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const configRows = [
  {
    key: "service_fee_bps",
    value: 1200,
    version: "v-1",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "fees",
  },
  {
    key: "owner_fee_bps",
    value: 0,
    version: "v-1",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "fees",
  },
  {
    key: "bid_floor_bps",
    value: 7000,
    version: "v-1",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "bidding",
  },
  {
    key: "bid_cap_bps",
    value: 13000,
    version: "v-1",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "bidding",
  },
  {
    key: "bid_step_bps",
    value: 500,
    version: "v-1",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "bidding",
  },
  {
    key: "bid_step_min_cents",
    value: 50,
    version: "v-1",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "bidding",
  },
  {
    key: "points_per_dollar",
    value: 100,
    version: "v-2",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "rewards",
    status: "scheduled",
    effectiveAt: "2026-12-05T10:00:00.000Z",
  },
  {
    key: "insurer_api_key",
    value: "sk_live_1234567890abcd4242",
    version: "v-3",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "insurance",
  },
  {
    key: "mfa_required",
    value: true,
    version: "v-4",
    changedBy: "ada@example.com",
    changedAt: "2026-11-29T10:00:00.000Z",
    group: "security",
  },
];

const auditRows = [
  {
    id: "a1",
    at: "2026-11-30T10:00:00.000Z",
    staffEmail: "sam@example.com",
    action: "refund_over_limit",
    module: "approvals",
    entityType: "approval_request",
    entityId: "req-1",
    result: "pending",
    reason: "Over the admin limit",
  },
  {
    id: "a2",
    at: "2026-11-29T10:00:00.000Z",
    staffEmail: "ada@example.com",
    action: "config_changed",
    module: "Configuration",
    entityType: "platform_config",
    entityId: "service_fee_bps",
    result: "success",
    reason: "Fee review",
  },
];

const historyRows = [
  {
    id: "h-1",
    key: "service_fee_bps",
    value: 1300,
    previous: 1200,
    status: "superseded",
    effectiveAt: null,
    reason: "Fee review",
    createdBy: "ada@example.com",
    createdAt: "2026-11-29T10:00:00.000Z",
  },
];

const flagRows = [
  {
    key: "auction_enabled",
    enabled: true,
    environment: "production",
    rollout: 100,
    rolloutExpiresAt: null,
    scheduledEnableAt: null,
  },
];

const staffRows = [
  {
    userId: "u-1",
    email: "ada@example.com",
    role: "admin",
    status: "active",
    refundLimitCents: 20000,
    refundDailyLimitCents: 100000,
    lastSignInAt: "2026-11-30T09:00:00.000Z",
  },
];

const healthRows = [
  {
    name: "Payment reconciliation",
    status: "ok",
    detail: "Last run two minutes ago",
    runNow: true,
    rpc: "staff_run_reconciliation",
  },
  { name: "Email queue", status: "warning", detail: "12 messages queued", runNow: true },
  { name: "Webhook backlog", status: "ok", detail: "No pending events" },
];

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown> = {}) => {
    if (fn === "staff_config_rows") return { data: { items: configRows }, error: null };
    if (fn === "staff_audit") {
      const moduleFilter = args.p_module as string | null | undefined;
      return {
        data: {
          items: moduleFilter
            ? auditRows.filter((row) => row.module === moduleFilter)
            : auditRows,
        },
        error: null,
      };
    }
    if (fn === "config_history") {
      const key = args.p_key as string | null | undefined;
      return {
        data: { items: key ? historyRows.filter((row) => row.key === key) : historyRows },
        error: null,
      };
    }
    if (fn === "flag_list") return { data: { items: flagRows }, error: null };
    if (fn === "staff_staff_list") return { data: { items: staffRows }, error: null };
    if (fn === "staff_health") return { data: { items: healthRows }, error: null };
    return { data: { ok: true }, error: null };
  });
});

async function chooseReason(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(await screen.findByRole("option", { name: label }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Note" }), {
    target: { value: "Reviewed by Super Admin" },
  });
}

it("decides an approval from the audit-backed queue with a reason", async () => {
  render(<ApprovalsView />);
  fireEvent.click(await screen.findByText("req-1"));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await chooseReason("Approved after review");
  fireEvent.click(screen.getByRole("button", { name: "Approve request" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_decide_approval", {
      p_request: "req-1",
      p_approve: true,
      p_reason: "approved: Reviewed by Super Admin",
    }),
  );
});

it("changes a configuration value, schedules it and records the reason", async () => {
  render(<ConfigView />);
  fireEvent.click(await screen.findByText("service_fee_bps"));
  fireEvent.click(await screen.findByRole("button", { name: "Change value" }));
  fireEvent.change(screen.getByRole("textbox", { name: "New value" }), { target: { value: "1500" } });
  fireEvent.change(screen.getByLabelText("Effective at"), { target: { value: "2026-12-01T10:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Add reason" }));
  await chooseReason("Fee adjustment");
  fireEvent.click(screen.getByRole("button", { name: "Save change" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("config_set", {
      p_key: "service_fee_bps",
      p_value: 1500,
      p_reason: "fee_adjustment: Reviewed by Super Admin",
      p_effective_at: new Date("2026-12-01T10:00").toISOString(),
    }),
  );
});

it("loads a group from the server to find settings beyond the initial result limit", async () => {
  const platformRow = { ...configRows[0]!, key: "site_name", group: "platform" };
  const modelRow = { ...platformRow, key: "ai_draft_model", value: "old-model" };
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown> = {}) => {
    if (fn === "staff_config_rows") {
      return { data: { items: args.p_group === "platform" ? [platformRow, modelRow] : [platformRow] }, error: null };
    }
    return { data: { ok: true }, error: null };
  });

  render(<ConfigView />);
  await screen.findByText("site_name");
  expect(screen.queryByText("ai_draft_model")).toBeNull();
  fireEvent.click(screen.getByRole("combobox", { name: "Load settings group" }));
  fireEvent.click(screen.getByRole("option", { name: "platform" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_config_rows", { p_group: "platform", p_search: null }));
  expect(await screen.findByText("ai_draft_model")).toBeTruthy();
});

it("searches all groups on the server for support settings", async () => {
  const supportRow = { ...configRows[0]!, key: "support_hours", group: "support" };
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown> = {}) => ({
    data: fn === "staff_config_rows"
      ? { items: args.p_search ? [supportRow] : [configRows[0], supportRow] }
      : { ok: true },
    error: null,
  }));
  render(<ConfigView />);
  await screen.findByText("support_hours");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search settings" }), {
    target: { value: "support_hours" },
  });
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_config_rows", {
    p_group: null, p_search: "support_hours",
  }));
  expect(screen.getByText("support_hours")).toBeTruthy();
});

it("reverts and cancels scheduled configuration with a version id", async () => {
  render(<ConfigView />);
  fireEvent.click(await screen.findByText("service_fee_bps"));
  fireEvent.click(screen.getByRole("button", { name: "Revert" }));
  await chooseReason("Correction");
  fireEvent.click(screen.getByRole("button", { name: "Revert" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("config_revert", {
      p_id: "v-1",
      p_reason: "correction: Reviewed by Super Admin",
    }),
  );

  fireEvent.click(await screen.findByText("points_per_dollar"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel scheduled" }));
  await chooseReason("Correction");
  fireEvent.click(screen.getByRole("button", { name: "Cancel change" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("config_cancel_scheduled", {
      p_id: "v-2",
      p_reason: "correction: Reviewed by Super Admin",
    }),
  );
});

it("shows live fee and bidding previews from configuration", async () => {
  const { unmount } = render(<FeesView />);
  expect(await screen.findByText(/renter fee \$12\.00, owner fee \$0\.00/)).toBeTruthy();
  unmount();

  render(<BiddingRulesView />);
  expect(await screen.findByText(/bid floor \$8\.40, Book now \$15\.60, minimum step \$0\.60/)).toBeTruthy();
});

it("shows 100 points as one dollar in the rewards preview", async () => {
  render(<RewardsControlView />);
  expect(await screen.findByText(/100 points = \$1\.00/)).toBeTruthy();
});

it("masks Vault keys in the insurance view", async () => {
  render(<InsuranceView />);
  expect(await screen.findByText(/•••• 4242/)).toBeTruthy();
  expect(screen.queryByText("sk_live_1234567890abcd4242")).toBeNull();
});

it("saves flag settings and supports emergency off", async () => {
  render(<FlagsView />);
  fireEvent.click(await screen.findByText("auction_enabled"));
  fireEvent.click(screen.getByRole("button", { name: "Save flag" }));
  await chooseReason("Incident response");
  fireEvent.click(screen.getByRole("button", { name: "Confirm flag" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("flag_set", {
      p_key: "auction_enabled",
      p_enabled: true,
      p_reason: "incident: Reviewed by Super Admin",
      p_rollout_percent: 100,
      p_ends_at: null,
      p_starts_at: null,
      p_environment: "production",
    }),
  );

  fireEvent.click(await screen.findByText("auction_enabled"));
  fireEvent.click(screen.getByRole("button", { name: "Emergency off" }));
  await chooseReason("Incident response");
  fireEvent.click(screen.getByRole("button", { name: "Turn off now" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("flag_emergency_off", {
      p_key: "auction_enabled",
      p_reason: "incident: Reviewed by Super Admin",
    }),
  );
});

it("sets staff refund limits in cents from dollar inputs", async () => {
  render(<StaffView />);
  fireEvent.click(await screen.findByText("ada@example.com"));
  expect(screen.getByText("$200.00 / $1,000.00 daily")).toBeTruthy();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Per-refund limit" }), {
    target: { value: "250" },
  });
  fireEvent.change(screen.getByRole("spinbutton", { name: "Daily refund limit" }), {
    target: { value: "1000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Set refund limits" }));
  await chooseReason("Policy update");
  fireEvent.click(screen.getByRole("button", { name: "Save limits" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_set_refund_limit", {
      p_user: "u-1",
      p_limit: 25000,
      p_daily: 100000,
      p_reason: "policy_update: Reviewed by Super Admin",
    }),
  );
});

it("filters configuration history by key and reverts a version", async () => {
  render(<HistoryView />);
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter history by key" }), {
    target: { value: "service_fee_bps" },
  });
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("config_history", { p_key: "service_fee_bps" }),
  );
  fireEvent.click(await screen.findByText("service_fee_bps"));
  fireEvent.click(screen.getByRole("button", { name: "Revert to previous" }));
  await chooseReason("Correction");
  fireEvent.click(screen.getByRole("button", { name: "Revert version" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("config_revert", {
      p_id: "h-1",
      p_reason: "correction: Reviewed by Super Admin",
    }),
  );
});

it("filters the audit log by module", async () => {
  render(<AuditView />);
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter audit by module" }), {
    target: { value: "Configuration" },
  });
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_audit", { p_module: "Configuration", p_limit: 100 }),
  );
  expect(await screen.findByText("config changed")).toBeTruthy();
});

it("enables Run now only for checks with a staff RPC", async () => {
  render(<HealthView />);
  const buttons = await screen.findAllByRole("button", { name: "Run now" });
  expect(buttons).toHaveLength(2);
  expect(buttons[0]).toBeEnabled();
  expect(buttons[1]).toBeDisabled();
  fireEvent.click(buttons[0]!);
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_run_reconciliation", {}));
});

it("links security to staff and audit and summarises session policy", async () => {
  render(<SecurityView />);
  expect(await screen.findByText(/mfa_required: true/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Manage staff access" }).getAttribute("href")).toBe(
    "/control/staff",
  );
  expect(screen.getByRole("link", { name: "Open audit log" }).getAttribute("href")).toBe("/control/audit");
});
