// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PromotionsView, RewardsControlView } from "./rewards-views";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

const member = {
  userId: "u1",
  name: "Maya Chen",
  emailMasked: "m***@example.com",
  points: 1200,
  heldPoints: 0,
  lifetimePoints: 3400,
  referrals: 3,
  lastActivity: "2026-11-30T10:00:00.000Z",
  status: "active",
  profileRoute: "/admin/users/u1",
};

const campaign = {
  id: "c1",
  name: "Weekend launch",
  points: 500,
  costCents: 500,
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2026-12-31T00:00:00.000Z",
  status: "scheduled",
};

const configRows = [
  { key: "reward_points_per_dollar", value: 2 },
  { key: "reward_points_value_cents", value: 100 },
  { key: "reward_signup_bonus", value: 500 },
  { key: "reward_referral_bonus", value: 250 },
  { key: "reward_monthly_cap", value: 2000 },
  { key: "reward_expiry_days", value: 365 },
];

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "staff_rewards") {
      return {
        data: {
          items: [member],
          campaigns: [campaign],
          summary: { pointsIssued: 1250, pointsRedeemed: 500, redemptions: 2, abuseHolds: 1 },
        },
        error: null,
      };
    }
    if (fn === "staff_config_rows") return { data: configRows, error: null };
    if (fn === "flag_list") {
      return {
        data: [{ key: "rewards_enabled", enabled: true, rolloutPercent: 100, emergencyOff: false }],
        error: null,
      };
    }
    return { data: { ok: true }, error: null };
  });
});

it("lists activity and records a reasoned abuse hold", async () => {
  render(<PromotionsView />);
  expect(await screen.findByText("Maya Chen")).toBeTruthy();
  expect(screen.getByText("Weekend launch")).toBeTruthy();
  expect(screen.getByText("1,250")).toBeTruthy();

  fireEvent.click(screen.getByText("Maya Chen"));
  fireEvent.change(screen.getByLabelText("Points to hold"), { target: { value: "250" } });
  fireEvent.click(screen.getByRole("button", { name: "Hold points" }));

  fireEvent.change(await screen.findByLabelText("Note"), {
    target: { value: "Duplicate account reported" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm hold" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_reward_hold", {
      p_user: "u1",
      p_points: 250,
      p_reason: "Duplicate account reported",
      p_code: "",
    }),
  );
});

it("shows reward rules, a live example and the flag status, then logs a config change", async () => {
  render(<RewardsControlView />);
  expect(await screen.findByText(/rewards_enabled is on/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open platform configuration" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open Feature flags" })).toBeTruthy();
  expect(await screen.findByText("$2.40")).toBeTruthy();

  fireEvent.click(screen.getAllByText("reward_signup_bonus")[0]!);
  fireEvent.change(await screen.findByLabelText("New value"), { target: { value: "750" } });
  fireEvent.click(screen.getByRole("button", { name: "Change value" }));
  fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "New campaign" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm change" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("config_set", {
      p_key: "reward_signup_bonus",
      p_value: 750,
      p_reason: "New campaign",
    }),
  );
});
