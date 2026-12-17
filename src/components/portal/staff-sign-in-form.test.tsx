// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StaffSignInForm } from "./staff-sign-in-form";

const replace = vi.fn();
const signOut = vi.fn(async () => undefined);
const getUser = vi.fn();
const getAal = vi.fn();
const verifyOtp = vi.fn();
const config = vi.hoisted(() => ({ googleEnabled: true, isError: false }));
vi.mock("@/components/auth/turnstile-check", async () => {
  const { useEffect } = await import("react");
  return { TurnstileCheck: ({ onToken }: { onToken: (token: string | null) => void }) => {
    useEffect(() => onToken("captcha-token"), [onToken]);
    return null;
  } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/supabase/browser", () => ({ getSupabaseBrowserClient: () => ({ auth: { signOut, getUser, verifyOtp, mfa: { getAuthenticatorAssuranceLevel: getAal } } }) }));
vi.mock("@/lib/queries/use-app-config", () => ({
  useAppConfig: () => ({
    data: config.isError ? undefined : { auth: { providers: [{ id: "google", enabled: config.googleEnabled }] } },
    isError: config.isError,
  }),
}));
vi.mock("@/lib/api/staff-auth", () => ({
  sendStaffEmailCode: vi.fn(async () => undefined),
  signInStaffWithGoogle: vi.fn(async () => undefined),
  verifyStaffEmailCode: vi.fn(async () => undefined),
  prepareStaffMfa: vi.fn(async () => ({ factorId: "factor", enrolled: true })),
  verifyStaffMfa: vi.fn(async () => undefined),
  recordStaffSignIn: vi.fn(async () => undefined),
  staffErrorMessage: (err: unknown) => (err instanceof Error ? err.message : "Error"),
}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/rpc", () => ({ callStaffRpc: (...args: unknown[]) => rpc(...args) }));

import { prepareStaffMfa, recordStaffSignIn, sendStaffEmailCode, signInStaffWithGoogle, verifyStaffMfa } from "@/lib/api/staff-auth";

beforeEach(() => {
  vi.clearAllMocks();
  config.googleEnabled = true;
  config.isError = false;
  rpc.mockResolvedValue({ role: "admin", status: "active" });
  getUser.mockResolvedValue({ data: { user: { id: "staff" } }, error: null });
  getAal.mockResolvedValue({ data: { currentLevel: "aal1", currentAuthenticationMethods: [{ method: "otp", timestamp: 1 }] }, error: null });
  verifyOtp.mockResolvedValue({ data: { user: { id: "staff" } }, error: null });
});

async function finishMfa() {
  fireEvent.change(await screen.findByRole("textbox", { name: "Email code" }), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Authenticator code" }), {
    target: { value: "654321" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

it("prefills the demo email and walks a supervisor into the supervisor app", async () => {
  render(<StaffSignInForm portal="supervisor" demoEmail="supervisor@demo.test" next="/supervisor/triage" />);
  expect(screen.getByRole("textbox", { name: "Support supervisor email" })).toHaveProperty("value", "supervisor@demo.test");
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  await finishMfa();
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/supervisor/triage"));
  expect(verifyStaffMfa).toHaveBeenCalledWith(expect.anything(), "factor", "654321");
  expect(recordStaffSignIn).toHaveBeenCalled();
});

it("keeps each staff app to its own role", async () => {
  for (const [portal, role, label] of [
    ["support", "admin", "Support agent"],
    ["supervisor", "agent", "Support supervisor"],
    ["admin", "admin", "Admin"],
  ] as const) {
    rpc.mockResolvedValue({ role, status: "active" });
    const view = render(<StaffSignInForm portal={portal} demoEmail="x@demo.test" />);
    fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
    await finishMfa();
    expect((await screen.findByRole("alert")).textContent).toContain(`not an active ${label}`);
    expect(replace).not.toHaveBeenCalled();
    view.unmount();
  }
});

it("uses the Super Admin flow and rejects an Admin account", async () => {
  rpc.mockResolvedValue({ role: "admin", status: "active" });
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" next="/control" />);
  expect(screen.getByText("superadmin@demo.test")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  await finishMfa();
  expect(await screen.findByRole("alert").then((el) => el.textContent)).toContain("not an active Admin");
  expect(signOut).toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it("shows the TOTP secret on first enrollment", async () => {
  vi.mocked(prepareStaffMfa).mockResolvedValueOnce({
    factorId: "new-factor",
    enrolled: false,
    secret: "JBSWY3DPEHPK3PXP",
    uri: "otpauth://totp/YBuy",
  });
  render(<StaffSignInForm portal="supervisor" demoEmail="supervisor@demo.test" />);
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  await finishMfa();
  expect(await screen.findByText("JBSWY3DPEHPK3PXP")).toBeTruthy();
});

it("sends a Super Admin link back to the Super Admin sign-in", async () => {
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" next="/control/config" />);
  fireEvent.click(screen.getByRole("button", { name: "Send sign-in email" }));
  await waitFor(() => expect(sendStaffEmailCode).toHaveBeenCalledWith(
    expect.anything(), "superadmin@demo.test", "/control/config", "control", "captcha-token",
  ));
});

it("starts Google sign-in for the selected portal", async () => {
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" next="/control/config" />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  await waitFor(() => expect(signInStaffWithGoogle).toHaveBeenCalledWith(
    expect.anything(), "control", "/control/config",
  ));
  expect(prepareStaffMfa).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it("hides Google sign-in when disabled in configuration", () => {
  config.googleEnabled = false;
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" />);
  expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
});

it("reports a configuration loading failure", () => {
  config.isError = true;
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" />);
  expect(screen.getByRole("alert").textContent).toContain("Google sign-in settings could not be loaded");
});

it("continues an email link to MFA and checks the staff role before opening the portal", async () => {
  rpc.mockResolvedValue({ role: "super_admin", status: "active" });
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" next="/control/config" resumeFromLink />);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Authenticator code" }), {
    target: { value: "654321" },
  });
  expect(replace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/control/config"));
  expect(verifyStaffMfa).toHaveBeenCalledWith(expect.anything(), "factor", "654321");
  expect(recordStaffSignIn).toHaveBeenCalled();
});

it("does not start MFA when the email link has no authenticated user", async () => {
  getUser.mockResolvedValue({ data: { user: null }, error: null });
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" resumeFromLink />);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/sign-in link/i);
  expect(prepareStaffMfa).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  expect(screen.getByRole("textbox", { name: "Admin email" })).toBeTruthy();
});

it("rejects the wrong role after link sign-in and MFA", async () => {
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" resumeFromLink />);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Authenticator code" }), {
    target: { value: "654321" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toContain("not an active Admin");
  expect(signOut).toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it("verifies token-hash links before starting MFA", async () => {
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" resumeFromLink tokenHash="email-token" />);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("textbox", { name: "Authenticator code" });
  expect(verifyOtp).toHaveBeenCalledWith({ token_hash: "email-token", type: "email" });
  expect(prepareStaffMfa).toHaveBeenCalled();
});

it("refuses an invalid token-hash link even if a session exists", async () => {
  verifyOtp.mockResolvedValue({ data: { user: null }, error: new Error("Link expired") });
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" resumeFromLink tokenHash="bad-token" />);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Link expired");
  expect(getUser).not.toHaveBeenCalled();
  expect(prepareStaffMfa).not.toHaveBeenCalled();
});

it("opens the app straight after Google sign-in, with no authenticator step", async () => {
  getAal.mockResolvedValue({ data: { currentLevel: "aal1", currentAuthenticationMethods: [{ method: "oauth", timestamp: 1 }] }, error: null });
  rpc.mockResolvedValue({ role: "super_admin", status: "active" });
  render(<StaffSignInForm portal="admin" demoEmail="superadmin@demo.test" next="/admin/staff" resumeFromLink />);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/admin/staff"));
  expect(prepareStaffMfa).not.toHaveBeenCalled();
  expect(verifyStaffMfa).not.toHaveBeenCalled();
});
