import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PhoneVerification } from "./phone-verification";
import * as PhoneApi from "@/lib/api/phone";
import type { SignupRewardStatus } from "@/lib/api/rewards";
import { queryKeys } from "@/lib/queries/keys";

const mocks = vi.hoisted(() => ({
  send: vi.fn(), verify: vi.fn(), mfa: vi.fn(), invalidate: vi.fn(),
  receipt: vi.fn(), cancel: vi.fn(), publish: vi.fn(),
}));
vi.mock("@/lib/api/phone", async (importOriginal) => ({
  ...await importOriginal<typeof PhoneApi>(),
  requestPhoneCode: mocks.send, verifyPhoneCode: mocks.verify, verifyPhoneMfa: mocks.mfa,
}));
vi.mock("@/lib/api/rewards", () => ({ getSignupRewardStatus: mocks.receipt }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate, cancelQueries: mocks.cancel, setQueryData: mocks.publish }),
}));
const rewards = { enabled: true, signupPoints: 725, valueOf100PointsCents: 200 };
const before: SignupRewardStatus = {
  userId: "00000000-0000-4000-8000-000000000001", status: "unverified", balancePoints: 10, grant: null,
};
const granted: SignupRewardStatus = {
  ...before, status: "granted", balancePoints: 932,
  grant: { id: "00000000-0000-4000-8000-000000000099", points: 500, creditCents: 500 },
};
const elementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
beforeEach(() => {
  mocks.send.mockReset().mockResolvedValue("+14025554821");
  mocks.verify.mockReset().mockResolvedValue(undefined);
  mocks.mfa.mockReset().mockResolvedValue(undefined);
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
  mocks.cancel.mockReset().mockResolvedValue(undefined);
  mocks.publish.mockReset();
  mocks.receipt.mockReset().mockResolvedValue(granted).mockResolvedValueOnce(before);
  vi.stubGlobal("matchMedia", vi.fn((media: string): MediaQueryList => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  })));
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: vi.fn(() => null) });
});
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  if (elementFromPoint) Object.defineProperty(document, "elementFromPoint", elementFromPoint);
  else Reflect.deleteProperty(document, "elementFromPoint");
});

async function submitPhone() {
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  const input = await screen.findByLabelText("6-digit SMS code");
  await act(async () => { fireEvent.change(input, { target: { value: "654321" } }); });
}

it("challenges the existing authenticator and retries sending only after MFA succeeds", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pchowdsutookdorsprec.supabase.co");
  mocks.send.mockRejectedValueOnce(new PhoneApi.PhoneMfaRequiredError("factor"));
  mocks.mfa.mockRejectedValueOnce(new Error("Invalid authenticator code"));
  render(<PhoneVerification rewards={rewards} />);
  expect(screen.getByText(/Test mode: use/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  const authenticator = await screen.findByLabelText("Authenticator code");
  expect(screen.queryByText(/Test mode: use/)).not.toBeInTheDocument();
  expect(screen.getByText(/current code from your authenticator app, not the SMS test code/)).toBeInTheDocument();
  await waitFor(() => expect(authenticator).toHaveFocus());
  fireEvent.change(authenticator, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
  await screen.findByText("Invalid authenticator code");
  expect(mocks.send).toHaveBeenCalledTimes(1);
  fireEvent.change(authenticator, { target: { value: "654321" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
  await screen.findByLabelText("6-digit SMS code");
  expect(screen.getByText(/Test mode: use/)).toBeInTheDocument();
  expect(mocks.mfa).toHaveBeenLastCalledWith("factor", "654321");
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Invalid authenticator code")).not.toBeInTheDocument();
});

it("resumes SMS verification after MFA without consuming an SMS attempt", async () => {
  mocks.verify.mockRejectedValueOnce(new PhoneApi.PhoneMfaRequiredError("factor"));
  const done = vi.fn();
  render(<PhoneVerification rewards={rewards} onDone={done} />);
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  fireEvent.change(await screen.findByLabelText("6-digit SMS code"), { target: { value: "654321" } });
  fireEvent.change(await screen.findByLabelText("Authenticator code"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify authenticator" }));
  const next = await screen.findByRole("button", { name: "Continue" });
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(next);
  expect(done).toHaveBeenCalledOnce();
  expect(mocks.verify).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Three attempts used. Resend for a new code.")).not.toBeInTheDocument();
});

it("shows test instructions only on the allowlisted dev phone step", () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pchowdsutookdorsprec.supabase.co");
  const { unmount } = render(<PhoneVerification rewards={rewards} />);
  expect(screen.getByText(/Test mode: use 555-555-0100, code 000000/)).toBeInTheDocument();
  expect(screen.getByText(/Each test number earns the bonus once. Use 555-555-0101, 0102/)).toBeInTheDocument();
  unmount();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://xwmnfnhnnxxaarbfkqrp.supabase.co");
  render(<PhoneVerification rewards={rewards} />);
  expect(screen.queryByText(/Test mode:/)).not.toBeInTheDocument();
});

it("gets skip confirmation amounts from configuration and keeps Add phone available", () => {
  const skip = vi.fn();
  render(<PhoneVerification rewards={rewards} onSkip={skip} />);
  expect(screen.getByText("+725 points")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  expect(screen.getByText("You'll miss 725 points ($14.50), and support is limited to messages (no call-backs).")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add phone" })).toBeInTheDocument();
  expect(skip).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Skip anyway" }));
  expect(skip).toHaveBeenCalledOnce();
});

it("verifies SMS, publishes the authoritative total and waits for focused Continue", async () => {
  const done = vi.fn();
  render(<PhoneVerification rewards={rewards} onDone={done} />);
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  await screen.findByLabelText("6-digit SMS code");
  fireEvent.change(screen.getByLabelText("6-digit SMS code"), { target: { value: "654321" } });
  const next = await screen.findByRole("button", { name: "Continue" });
  expect(next).toHaveFocus();
  expect(done).not.toHaveBeenCalled();
  expect(mocks.publish).toHaveBeenCalledWith(queryKeys.signupReward(before.userId), granted);
  expect(screen.getByRole("status")).toHaveTextContent("500 points added. 5 dollars rental credit.");
  expect(document.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
  fireEvent.click(next);
  expect(done).toHaveBeenCalledOnce();
  expect(mocks.verify).toHaveBeenCalledWith("+14025554821", "654321");
});

it("never celebrates Auth success until the server returns a new ledger entry", async () => {
  let resolve!: (receipt: SignupRewardStatus) => void;
  mocks.receipt.mockReset().mockResolvedValueOnce(before).mockImplementationOnce(() =>
    new Promise<SignupRewardStatus>((done) => { resolve = done; }));
  render(<PhoneVerification rewards={rewards} />);
  await submitPhone();
  expect(screen.getByRole("heading", { name: "Phone verified" })).toBeInTheDocument();
  expect(screen.getByText("Checking signup reward...")).toBeInTheDocument();
  expect(document.querySelector("[data-reward-celebration]")).toBeNull();
  expect(mocks.publish).not.toHaveBeenCalled();
  await act(async () => resolve(granted));
  await waitFor(() => expect(document.querySelector("[data-reward-celebration]")).not.toBeNull());
});

it("retries reward status without resubmitting an already successful SMS code", async () => {
  mocks.receipt.mockReset().mockResolvedValueOnce(before)
    .mockRejectedValueOnce(new Error("Rewards unavailable")).mockResolvedValue(granted);
  render(<PhoneVerification rewards={rewards} />);
  await submitPhone();
  expect(screen.getByText("Rewards unavailable")).toBeInTheDocument();
  expect(document.querySelector("[data-reward-celebration]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry reward status" }));
  await screen.findByText("points added");
  expect(mocks.verify).toHaveBeenCalledOnce();
});

it.each(["already_claimed", "rewards_off"] as const)("does not celebrate a %s receipt", async (status) => {
  mocks.receipt.mockReset().mockResolvedValueOnce(before).mockResolvedValue({ ...before, status });
  render(<PhoneVerification rewards={rewards} />);
  await submitPhone();
  expect(screen.getByRole("heading", { name: "Phone verified" })).toBeInTheDocument();
  expect(document.querySelector("[data-reward-celebration]")).toBeNull();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  if (status === "already_claimed") {
    expect(screen.getByText("Phone verified. This number already earned the signup bonus.")).toBeInTheDocument();
  } else expect(screen.queryByText(/signup bonus/)).not.toBeInTheDocument();
});

it("does not replay an existing ledger reward when changing or revisiting a verified phone", async () => {
  mocks.receipt.mockReset().mockResolvedValue(granted);
  const { unmount } = render(<PhoneVerification rewards={rewards} />);
  await submitPhone();
  expect(screen.getByText("Your signup bonus was already added.")).toBeInTheDocument();
  expect(document.querySelector("[data-reward-celebration]")).toBeNull();
  unmount();
  render(<PhoneVerification rewards={rewards} verified />);
  await screen.findByText("Your signup bonus was already added.");
  expect(document.querySelector("[data-reward-celebration]")).toBeNull();
});

it("limits verification to three attempts and enables resend at 60 seconds", async () => {
  vi.useFakeTimers();
  mocks.verify.mockRejectedValue(new Error("Invalid code"));
  render(<PhoneVerification rewards={rewards} />);
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send code" })); });
  expect(screen.getByRole("button", { name: "Resend in 60s" })).toBeDisabled();
  for (let i = 0; i < 3; i++) {
    await act(async () => { fireEvent.change(screen.getByLabelText("6-digit SMS code"), { target: { value: "000000" } }); });
    expect(mocks.verify).toHaveBeenCalledTimes(i + 1);
    expect(screen.getByText("Invalid code")).toBeInTheDocument();
    expect(screen.getByLabelText("6-digit SMS code")).toHaveValue("");
  }
  expect(screen.getByLabelText("6-digit SMS code")).toBeDisabled();
  act(() => { vi.advanceTimersByTime(59_000); });
  expect(screen.getByRole("button", { name: "Resend in 1s" })).toBeDisabled();
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(screen.getByRole("button", { name: "Resend code" })).toBeEnabled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend code" })); });
  expect(screen.queryByText("Invalid code")).not.toBeInTheDocument();
  expect(screen.getByLabelText("6-digit SMS code")).toBeEnabled();
});

it("formats national and pasted E.164 numbers and submits E.164", async () => {
  const user = userEvent.setup();
  render(<PhoneVerification rewards={rewards} />);
  const input = screen.getByLabelText("Phone number");
  fireEvent.change(input, { target: { value: "4025554" } });
  expect(input).toHaveValue("(402) 555-4");
  await user.clear(input);
  await user.click(input);
  await user.paste("+1 (402) 555-4821");
  expect(input).toHaveValue("(402) 555-4821");
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  await screen.findByLabelText("6-digit SMS code");
  expect(mocks.send).toHaveBeenCalledWith("+14025554821");
});

it("validates the phone only on blur or submit", () => {
  render(<PhoneVerification rewards={rewards} />);
  const input = screen.getByLabelText("Phone number");
  fireEvent.change(input, { target: { value: "402" } });
  expect(screen.queryByText("Enter a valid US phone number.")).not.toBeInTheDocument();
  fireEvent.blur(input);
  expect(screen.getByText("Enter a valid US phone number.")).toBeInTheDocument();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("verifies on the sixth digit and masks the confirmed number", async () => {
  mocks.receipt.mockReset().mockResolvedValueOnce(before).mockResolvedValue({ ...before, status: "rewards_off" });
  render(<PhoneVerification rewards={rewards} />);
  fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "4025554821" } });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  const input = await screen.findByLabelText("6-digit SMS code");
  fireEvent.change(input, { target: { value: "65432" } });
  fireEvent.submit(input.closest("form")!);
  expect(mocks.verify).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "654321" } });
  expect(await screen.findByText("(402) ***-4821")).toBeInTheDocument();
  expect(mocks.verify).toHaveBeenCalledWith("+14025554821", "654321");
});

it("shows a masked number when revisiting a verified phone", async () => {
  mocks.receipt.mockReset().mockResolvedValue(granted);
  render(<PhoneVerification rewards={rewards} verified verifiedPhone="+14025554821" />);
  expect(screen.getByText("(402) ***-4821")).toBeInTheDocument();
  await screen.findByText("Your signup bonus was already added.");
});
