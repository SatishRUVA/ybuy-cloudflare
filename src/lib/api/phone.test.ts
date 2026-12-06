import { requestPhoneCode, verifyPhoneCode } from "./phone";
import { usPhone } from "@/lib/validation/phone";

const auth = vi.hoisted(() => ({ updateUser: vi.fn(), verifyOtp: vi.fn() }));
vi.mock("@/lib/supabase/lazy", () => ({ loadSupabaseBrowserClient: async () => ({ auth }) }));
beforeEach(() => {
  auth.updateUser.mockReset().mockResolvedValue({ error: null });
  auth.verifyOtp.mockReset().mockResolvedValue({ data: { user: { phone_confirmed_at: "2026-12-05" } }, error: null });
});

it("normalizes a US number and uses the phone-change verification flow", async () => {
  expect(await requestPhoneCode("(402) 555-4821")).toBe("+14025554821");
  expect(auth.updateUser).toHaveBeenCalledWith({ phone: "+14025554821" });
  await verifyPhoneCode("+14025554821", "654321");
  expect(auth.verifyOtp).toHaveBeenCalledWith({ phone: "+14025554821", token: "654321", type: "phone_change" });
});

it.each(["+14165554821", "+447911123456", "+11115554821", "+14022114821", "4021234567", "4025554821 ext 1"])("rejects non-US or invalid NANP input %s", async (value) => {
  expect(usPhone(value)).toBeNull();
  await expect(requestPhoneCode(value)).rejects.toThrow("valid US");
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("shows duplicate-number refusals and invalid OTP errors clearly", async () => {
  auth.updateUser.mockResolvedValue({ error: { code: "phone_exists" } });
  await expect(requestPhoneCode("4025554821")).rejects.toThrow("This number is already on another account");
  auth.verifyOtp.mockResolvedValue({ error: { code: "otp_expired" } });
  await expect(verifyPhoneCode("+14025554821", "654321")).rejects.toThrow("invalid or expired");
});

it("does not claim success without an authoritative phone confirmation", async () => {
  auth.verifyOtp.mockResolvedValue({ data: { user: {} }, error: null });
  await expect(verifyPhoneCode("+14025554821", "654321")).rejects.toThrow("not confirmed");
});
