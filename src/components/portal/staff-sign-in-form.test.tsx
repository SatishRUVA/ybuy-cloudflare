// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StaffSignInForm } from "./staff-sign-in-form";

const replace = vi.fn();
const signOut = vi.fn(async () => undefined);
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/supabase/browser", () => ({ getSupabaseBrowserClient: () => ({ auth: { signOut } }) }));
vi.mock("@/lib/api/staff-auth", () => ({
  sendStaffEmailCode: vi.fn(async () => undefined),
  verifyStaffEmailCode: vi.fn(async () => undefined),
  prepareStaffMfa: vi.fn(async () => ({ factorId: "factor", enrolled: true })),
  verifyStaffMfa: vi.fn(async () => undefined),
  recordStaffSignIn: vi.fn(async () => undefined),
  staffErrorMessage: (err: unknown) => (err instanceof Error ? err.message : "Error"),
}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/rpc", () => ({ callStaffRpc: (...args: unknown[]) => rpc(...args) }));

import { prepareStaffMfa, recordStaffSignIn, verifyStaffMfa } from "@/lib/api/staff-auth";

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ role: "admin", status: "active" });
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

it("prefills the demo email and walks Admin login into the portal", async () => {
  render(<StaffSignInForm portal="admin" demoEmail="admin@demo.test" next="/admin/bookings" />);
  expect(screen.getByRole("textbox", { name: "Admin email" })).toHaveProperty("value", "admin@demo.test");
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  await finishMfa();
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/admin/bookings"));
  expect(verifyStaffMfa).toHaveBeenCalledWith(expect.anything(), "factor", "654321");
  expect(recordStaffSignIn).toHaveBeenCalled();
});

it("uses the Super Admin flow and rejects an Admin account", async () => {
  rpc.mockResolvedValue({ role: "admin", status: "active" });
  render(<StaffSignInForm portal="control" demoEmail="superadmin@demo.test" next="/control" />);
  expect(screen.getByText("superadmin@demo.test")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  await finishMfa();
  expect(await screen.findByRole("alert").then((el) => el.textContent)).toContain("not an active Super Admin");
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
  render(<StaffSignInForm portal="admin" demoEmail="admin@demo.test" />);
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  await finishMfa();
  expect(await screen.findByText("JBSWY3DPEHPK3PXP")).toBeTruthy();
});
