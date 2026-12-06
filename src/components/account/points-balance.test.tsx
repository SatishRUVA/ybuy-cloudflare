import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PointsBalance } from "./points-balance";
import { queryKeys } from "@/lib/queries/keys";
import type { SignupRewardStatus } from "@/lib/api/rewards";

const mocks = vi.hoisted(() => ({ receipt: vi.fn() }));
vi.mock("@/lib/api/rewards", () => ({ getSignupRewardStatus: mocks.receipt }));
const before: SignupRewardStatus = {
  userId: "00000000-0000-4000-8000-000000000001", status: "unverified", balancePoints: 10, grant: null,
};
beforeEach(() => {
  mocks.receipt.mockReset().mockResolvedValue(before);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("updates both header and account counters to the server total, without award arithmetic or announcements", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PointsBalance userId={before.userId} /><PointsBalance userId={before.userId} /></QueryClientProvider>);
  await waitFor(() => expect(screen.getAllByText("10 reward points")).toHaveLength(2));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  const confirmed: SignupRewardStatus = { ...before, status: "granted", balancePoints: 932,
    grant: { id: "00000000-0000-4000-8000-000000000099", points: 500, creditCents: 500 } };
  await act(async () => {
    client.setQueryData(queryKeys.signupReward(before.userId), confirmed);
    vi.advanceTimersByTime(1);
  });
  act(() => { vi.advanceTimersByTime(400); });
  expect(document.querySelectorAll(".points-balance-highlight")).toHaveLength(2);
  for (const number of document.querySelectorAll(".tabular-nums")) {
    const current = Number(number.textContent?.split(" ")[0]);
    expect(current).toBeGreaterThan(10);
    expect(current).toBeLessThan(932);
  }
  act(() => { vi.advanceTimersByTime(416); });
  for (const number of document.querySelectorAll(".tabular-nums")) expect(number).toHaveTextContent("932 points");
  expect(document.querySelectorAll("[aria-live]")).toHaveLength(0);
});

it("shows errors rather than a fake zero balance when the signed-in account changes", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.receipt.mockResolvedValue({ ...before, userId: "00000000-0000-4000-8000-000000000002" });
  render(<QueryClientProvider client={client}><PointsBalance userId={before.userId} /></QueryClientProvider>);
  await screen.findByText("Points unavailable", {}, { timeout: 2500 });
  expect(screen.queryByText("0 points")).not.toBeInTheDocument();
});
