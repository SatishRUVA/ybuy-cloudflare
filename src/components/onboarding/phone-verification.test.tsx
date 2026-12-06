import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PhoneVerification } from "./phone-verification";
import * as PhoneApi from "@/lib/api/phone";

const mocks = vi.hoisted(() => ({ send: vi.fn(), verify: vi.fn(), mfa: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/lib/api/phone", async (importOriginal) => ({
  ...await importOriginal<typeof PhoneApi>(),
  requestPhoneCode: mocks.send, verifyPhoneCode: mocks.verify, verifyPhoneMfa: mocks.mfa,
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
const rewards = { enabled: true, signupPoints: 725, valueOf100PointsCents: 200 };
beforeEach(() => {
  mocks.send.mockReset().mockResolvedValue("+14025554821");
  mocks.verify.mockReset().mockResolvedValue(undefined);
  mocks.mfa.mockReset().mockResolvedValue(undefined);
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it("challenges the existing authenticator and retries sending only after MFA succeeds", async () => {
  mocks.send.mockRejectedValueOnce(new PhoneApi.PhoneMfaRequiredError("factor"));
  mocks.mfa.mockRejectedValueOnce(new Error("Invalid authenticator code"));
  render(<PhoneVerification rewards={rewards} />);
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  const authenticator = await screen.findByLabelText("Authenticator code");
  await waitFor(() => expect(authenticator).toHaveFocus());
  fireEvent.change(authenticator, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
  await screen.findByText("Invalid authenticator code");
  expect(mocks.send).toHaveBeenCalledTimes(1);
  fireEvent.change(authenticator, { target: { value: "654321" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
  await screen.findByLabelText("6-digit SMS code");
  expect(mocks.mfa).toHaveBeenLastCalledWith("factor", "654321");
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Invalid authenticator code")).not.toBeInTheDocument();
});

it("resumes SMS verification after MFA without consuming an SMS attempt", async () => {
  mocks.verify.mockRejectedValueOnce(new PhoneApi.PhoneMfaRequiredError("factor"));
  const done = vi.fn();
  render(<PhoneVerification rewards={rewards} onDone={done} />);
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  fireEvent.change(await screen.findByLabelText("6-digit SMS code"), { target: { value: "654321" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify phone" }));
  fireEvent.change(await screen.findByLabelText("Authenticator code"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(mocks.verify).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Three attempts used. Resend for a new code.")).not.toBeInTheDocument();
});

it("shows test instructions only on the allowlisted dev phone step", () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pchowdsutookdorsprec.supabase.co");
  const { unmount } = render(<PhoneVerification rewards={rewards} />);
  expect(screen.getByText(/Test mode: use 555-555-0100, code 000000/)).toBeInTheDocument();
  unmount();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://xwmnfnhnnxxaarbfkqrp.supabase.co");
  render(<PhoneVerification rewards={rewards} />);
  expect(screen.queryByText(/Test mode:/)).not.toBeInTheDocument();
});

it("gets skip confirmation amounts from configuration and keeps Add phone available", () => {
  const skip = vi.fn();
  render(<PhoneVerification rewards={rewards} onSkip={skip} />);
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  expect(screen.getByText("You'll miss 725 points ($14.50), and support is limited to messages (no call-backs).")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add phone" })).toBeInTheDocument();
  expect(skip).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Skip anyway" }));
  expect(skip).toHaveBeenCalledOnce();
});

it("verifies SMS, refreshes authoritative state and completes", async () => {
  const done = vi.fn();
  render(<PhoneVerification rewards={rewards} onDone={done} />);
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  await screen.findByLabelText("6-digit SMS code");
  fireEvent.change(screen.getByLabelText("6-digit SMS code"), { target: { value: "654321" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify phone" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(mocks.verify).toHaveBeenCalledWith("+14025554821", "654321");
});

it("limits verification to three attempts and enables resend at 60 seconds", async () => {
  vi.useFakeTimers();
  mocks.verify.mockRejectedValue(new Error("Invalid code"));
  render(<PhoneVerification rewards={rewards} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send code" })); });
  expect(screen.getByRole("button", { name: "Resend in 60s" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("6-digit SMS code"), { target: { value: "000000" } });
  for (let i = 0; i < 3; i++) {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Verify phone" })); });
    expect(mocks.verify).toHaveBeenCalledTimes(i + 1);
    expect(screen.getByText("Invalid code")).toBeInTheDocument();
  }
  expect(screen.getByRole("button", { name: "Verify phone" })).toBeDisabled();
  act(() => { vi.advanceTimersByTime(59_000); });
  expect(screen.getByRole("button", { name: "Resend in 1s" })).toBeDisabled();
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(screen.getByRole("button", { name: "Resend code" })).toBeEnabled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend code" })); });
  expect(screen.queryByText("Invalid code")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("6-digit SMS code"), { target: { value: "654321" } });
  expect(screen.getByRole("button", { name: "Verify phone" })).toBeEnabled();
});
