import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AccountView } from "./account-view";

const mocks = vi.hoisted(() => ({
  update: vi.fn(), push: vi.fn(), invalidate: vi.fn(), aboutYouRpc: vi.fn(),
  profile: { firstName: "Ada", lastName: "Jones", city: "Omaha", postalCode: "68132", phone: null },
}));
const BOOKING = "80000000-0000-4000-8000-000000000001";
const receipt = {
  id: BOOKING,
  publicCode: "YB-1234",
  item: "Folding tables",
  startDate: "2027-03-10",
  endDate: "2027-03-13",
  paidAt: "2027-03-01T12:00:00Z",
};
const receipts = {
  items: [receipt],
  page: 1,
  pageSize: 20 as const,
  total: 1,
};
const payoutAccount = {
  accountId: "acct_1",
  detailsSubmitted: true,
  payoutsEnabled: true,
  chargesEnabled: false,
  requirementsDue: ["external_account"],
};
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}));
vi.mock("@/lib/queries/use-profile", () => ({
  useMyProfile: () => ({ data: mocks.profile }),
  useAuthUser: () => ({ data: { phoneConfirmed: false } }),
}));
vi.mock("@/lib/queries/use-app-config", () => ({
  useAppConfig: () => ({ data: { rewards: { enabled: true, signupPoints: 500, valueOf100PointsCents: 100 } } }),
}));
vi.mock("@/components/onboarding/phone-verification", () => ({
  PhoneVerification: ({ onDone }: { onDone: () => void }) => <button onClick={onDone}>Verify phone</button>,
}));
vi.mock("@/lib/api/profile", () => ({ updateMyProfile: mocks.update }));
vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: mocks.aboutYouRpc }),
}));
vi.mock("@/lib/location/location-context", () => ({ useLocation: () => ({ recent: [], clearRecent: vi.fn() }) }));
vi.mock("@/lib/api/call", () => ({
  apiCall: vi.fn(async (path: string) => path === "/api/account/blocked" ? [] : { blockers: {}, canDelete: true }),
  ApiError: class extends Error {},
  errorText: () => "Error",
}));

beforeEach(() => {
  mocks.update.mockReset().mockResolvedValue({});
  mocks.push.mockReset();
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
  mocks.aboutYouRpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
});

it("keeps profile edits separate from verified phone updates and resumes callbacks after verification", async () => {
  const { rerender } = render(
    <AccountView
      email="a@example.com"
      providers={[]}
      returnTo="/?help=callback"
      receipts={receipts}
      payoutAccount={payoutAccount}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
  expect(mocks.update.mock.calls[0]?.[0]).not.toHaveProperty("phone");
  rerender(<AccountView email="a@example.com" providers={[]} returnTo="/?help=callback" receipts={receipts} payoutAccount={payoutAccount} section="verification" />);
  fireEvent.click(screen.getByRole("button", { name: "Verify phone" }));
  expect(mocks.push).toHaveBeenCalledWith("/?help=callback");
});

it("shows paid receipt links and Stripe tax-form information when a payout account exists", () => {
  const manyReceipts = {
    ...receipts,
    items: Array.from({ length: 20 }, (_, i) => ({
      ...receipt,
      id: `80000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      item: `Folding table ${i + 1}`,
    })),
    total: 21,
  };
  const { rerender } = render(<AccountView email={null} providers={[]} receipts={manyReceipts} payoutAccount={payoutAccount} section="receipts" />);

  expect(screen.getByRole("link", { name: "Receipt for Folding table 1, paid Mar 1, 2027" })).toHaveAttribute("href", `/bookings/${manyReceipts.items[0]?.id}/receipt`);
  expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", "/account?section=receipts&receiptsPage=2");
  rerender(<AccountView email={null} providers={[]} receipts={manyReceipts} payoutAccount={payoutAccount} section="taxes" />);
  expect(screen.getByRole("heading", { name: "Tax forms" })).toBeVisible();
  expect(screen.getByText("Tax forms for your earnings are issued by Stripe.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Open Stripe dashboard" })).toBeVisible();
  expect(screen.getByText("Stripe needs more information")).toBeVisible();
  expect(screen.getByRole("link", { name: "Continue payout setup" })).toHaveAttribute("href", "/owner/become");
});

it("does not show tax forms when there is no payout account", () => {
  render(<AccountView email={null} providers={[]} receipts={{ ...receipts, items: [], total: 0 }} payoutAccount={null} />);

  expect(screen.queryByRole("heading", { name: "Tax forms" })).not.toBeInTheDocument();
  expect(screen.queryByText("Tax forms for your earnings are issued by Stripe.")).not.toBeInTheDocument();
});

it("shows optional About you only when enabled and saves Prefer not to say", async () => {
  const { rerender } = render(<AccountView email={null} providers={[]} receipts={receipts} payoutAccount={null} />);
  expect(screen.queryByRole("link", { name: "About you" })).not.toBeInTheDocument();

  rerender(<AccountView
    email={null}
    providers={[]}
    receipts={receipts}
    payoutAccount={null}
    supportAboutYou={{ enabled: true, dateOfBirth: null, aboutYou: null }}
    section="about-you"
  />);
  expect(screen.getByRole("heading", { name: "About you" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("How do you describe yourself?"), { target: { value: "prefer_not_to_say" } });
  fireEvent.click(screen.getByRole("button", { name: "Review answers…" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Save these answers?" })).getByRole("button", { name: "Save About you" }));
  await waitFor(() => expect(mocks.aboutYouRpc).toHaveBeenCalledWith("my_support_about_you_save", {
    p_date_of_birth: null,
    p_about_you: "prefer_not_to_say",
  }));
});

it("links each available section and selects only the requested pane", () => {
  const { rerender } = render(<AccountView email={null} providers={[]} receipts={receipts} payoutAccount={null} />);
  expect(screen.getByRole("link", { name: "Receipts" })).toHaveAttribute("href", "/account?section=receipts");
  expect(screen.queryByRole("link", { name: "Tax forms" })).not.toBeInTheDocument();
  rerender(<AccountView email={null} providers={[]} receipts={receipts} payoutAccount={null} section="blocked" />);
  expect(screen.getByRole("link", { name: "‹ Account" })).toHaveAttribute("href", "/account");
  expect(screen.queryByRole("heading", { name: "Profile" })).not.toBeInTheDocument();
});
