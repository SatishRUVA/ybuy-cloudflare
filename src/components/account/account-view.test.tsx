import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AccountView } from "./account-view";

const mocks = vi.hoisted(() => ({
  update: vi.fn(), push: vi.fn(), invalidate: vi.fn(),
  profile: { firstName: "Ada", lastName: "Jones", city: "Omaha", postalCode: "68132", phone: null },
}));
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
});

it("keeps profile edits separate from verified phone updates and resumes callbacks after verification", async () => {
  render(<AccountView email="a@example.com" providers={[]} returnTo="/?help=callback" />);
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
  expect(mocks.update.mock.calls[0]?.[0]).not.toHaveProperty("phone");
  fireEvent.click(screen.getByRole("button", { name: "Verify phone" }));
  expect(mocks.push).toHaveBeenCalledWith("/?help=callback");
});
