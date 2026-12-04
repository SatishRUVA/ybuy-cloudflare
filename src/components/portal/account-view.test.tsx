// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { AccountView } from "./account-view";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({
    data: {
      role: "admin",
      status: "active",
      refundLimitCents: 15000,
      refundDailyLimitCents: 50000,
    },
    error: null,
  });
});

it("shows server-owned staff role and refund limits", async () => {
  render(<AccountView />);
  expect(await screen.findByText("admin")).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith("staff_me", {});
  expect(screen.getByText("$150.00")).toBeTruthy();
  expect(screen.getByText("$500.00")).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Manage staff access/ })).toBeNull();
});
