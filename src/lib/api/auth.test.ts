// @vitest-environment jsdom
import { sendEmailSignIn } from "./auth";

const signInWithOtp = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/lazy", () => ({
  loadSupabaseBrowserClient: async () => ({ auth: { signInWithOtp } }),
}));

beforeEach(() => {
  signInWithOtp.mockReset();
  signInWithOtp.mockResolvedValue({ error: null });
});

it("refuses to request an email without a CAPTCHA token", async () => {
  await expect(sendEmailSignIn("user@example.com", "")).rejects.toMatchObject({ code: "captcha_required" });
  expect(signInWithOtp).not.toHaveBeenCalled();
});

it("passes the CAPTCHA token to Supabase", async () => {
  await sendEmailSignIn("user@example.com", "captcha-token", "/owner");
  expect(signInWithOtp).toHaveBeenCalledWith(expect.objectContaining({
    email: "user@example.com",
    options: expect.objectContaining({ captchaToken: "captcha-token", shouldCreateUser: true }),
  }));
});

it("shows the permanent-address message returned by the signup hook", async () => {
  signInWithOtp.mockResolvedValue({ error: { message: "Please use a permanent email address." } });
  await expect(sendEmailSignIn("user@mailinator.com", "captcha-token")).rejects.toMatchObject({
    code: "disposable_email",
  });
});
