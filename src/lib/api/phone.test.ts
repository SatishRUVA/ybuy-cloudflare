import { PhoneMfaRequiredError, requestPhoneCode, verifyPhoneCode, verifyPhoneMfa } from "./phone";
import { usPhone } from "@/lib/validation/phone";

const auth = vi.hoisted(() => ({
  updateUser: vi.fn(), verifyOtp: vi.fn(),
  mfa: { listFactors: vi.fn(), challengeAndVerify: vi.fn() },
}));
vi.mock("@/lib/supabase/lazy", () => ({ loadSupabaseBrowserClient: async () => ({ auth }) }));
beforeEach(() => {
  auth.updateUser.mockReset().mockResolvedValue({ error: null });
  auth.verifyOtp.mockReset().mockResolvedValue({ data: { user: { phone_confirmed_at: "2026-12-05" } }, error: null });
  auth.mfa.listFactors.mockReset().mockResolvedValue({ data: { totp: [{ id: "factor", status: "verified" }] }, error: null });
  auth.mfa.challengeAndVerify.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

it("requires an existing authenticator when Auth rejects the phone update at AAL1", async () => {
  auth.updateUser.mockResolvedValueOnce({ error: { code: "insufficient_aal" } });
  await expect(requestPhoneCode("4025554821")).rejects.toMatchObject({
    factorId: "factor", message: "Confirm your authenticator before changing your phone.",
  });
  await verifyPhoneMfa("factor", "123456");
  expect(auth.mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: "factor", code: "123456" });
  expect(await requestPhoneCode("4025554821")).toBe("+14025554821");
});

it("preserves MFA errors and refuses to invent an authenticator for the account", async () => {
  auth.updateUser.mockResolvedValue({ error: { code: "insufficient_aal" } });
  auth.mfa.listFactors.mockResolvedValue({ data: { totp: [] }, error: null });
  await expect(requestPhoneCode("4025554821")).rejects.toThrow("enabled second factor");
  auth.mfa.challengeAndVerify.mockResolvedValue({ error: new Error("Invalid authenticator code") });
  await expect(verifyPhoneMfa("factor", "123456")).rejects.toThrow("Invalid authenticator code");
});

it("also requests MFA if Auth requires it while verifying the SMS", async () => {
  auth.verifyOtp.mockResolvedValue({ error: { code: "insufficient_aal" } });
  await expect(verifyPhoneCode("+14025554821", "654321")).rejects.toBeInstanceOf(PhoneMfaRequiredError);
});

it.each(["555-555-0100", "+15555550101", "15555550102", "555-555-0103", "555-555-0199"])("verifies the allowlisted dev-only fictional number %s", async (value) => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pchowdsutookdorsprec.supabase.co");
  expect(usPhone(value)).toBeNull();
  const phone = await requestPhoneCode(value);
  expect(auth.updateUser).toHaveBeenCalledWith({ phone });
  await verifyPhoneCode(phone, "000000");
  expect(auth.verifyOtp).toHaveBeenCalledWith({ phone, token: "000000", type: "phone_change" });
});

it.each(["https://xwmnfnhnnxxaarbfkqrp.supabase.co", "http://localhost:54321"])("does not relax US validation for other targets: %s", async (target) => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", target);
  await expect(requestPhoneCode("555-555-0100")).rejects.toThrow("valid US");
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("does not accept other fictional phones on dev", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pchowdsutookdorsprec.supabase.co");
  await expect(requestPhoneCode("555-555-0200")).rejects.toThrow("valid US");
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
  await expect(requestPhoneCode("4025554821")).rejects.toThrow("This number is already on another account.");
  auth.verifyOtp.mockResolvedValue({ error: { code: "otp_expired" } });
  await expect(verifyPhoneCode("+14025554821", "654321")).rejects.toThrow("invalid or expired");
});

it("does not claim success without an authoritative phone confirmation", async () => {
  auth.verifyOtp.mockResolvedValue({ data: { user: {} }, error: null });
  await expect(verifyPhoneCode("+14025554821", "654321")).rejects.toThrow("not confirmed");
});
