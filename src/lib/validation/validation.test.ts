import { EmailCodeSchema, EmailSignInSchema } from "./auth";
import { OnboardingSchema } from "./onboarding";

const valid = {
  firstName: "Claire",
  lastName: "Bennett-O'Neil",
  city: "Omaha",
  postalCode: "68132",
  intendedUse: "both" as const,
  acceptTerms: true as const,
};

type Parsed = { success: boolean; error?: { issues: { message: string }[] } };
const firstError = (r: Parsed) => (r.success ? null : r.error?.issues[0]?.message);

describe("sign-in validation", () => {
  it("accepts and trims a normal email", () => {
    expect(EmailSignInSchema.parse({ email: "  claire@example.com " }).email).toBe(
      "claire@example.com",
    );
  });

  it.each([
    ["", "Enter your email address."],
    ["claire", "Enter an email address like name@example.com."],
    ["claire@", "Enter an email address like name@example.com."],
  ])("rejects %j", (email, message) => {
    expect(firstError(EmailSignInSchema.safeParse({ email }))).toBe(message);
  });

  it("requires a 6-digit code", () => {
    expect(EmailCodeSchema.safeParse({ code: "482916" }).success).toBe(true);
    expect(firstError(EmailCodeSchema.safeParse({ code: "4829" }))).toBe(
      "Enter the 6-digit code from your email.",
    );
    expect(EmailCodeSchema.safeParse({ code: "48291a" }).success).toBe(false);
  });
});

describe("onboarding validation", () => {
  it("accepts a complete profile, incl. accented and hyphenated names and ZIP+4", () => {
    expect(OnboardingSchema.safeParse(valid).success).toBe(true);
    expect(
      OnboardingSchema.safeParse({ ...valid, firstName: "Zoë", postalCode: "68132-1234" }).success,
    ).toBe(true);
  });

  it.each([
    [{ firstName: "" }, "Enter your first name."],
    [{ lastName: "x".repeat(51) }, "Last name must be 50 characters or fewer."],
    [{ firstName: "Cl@ire" }, "Use letters only in your first name."],
    [{ city: "O" }, "Enter your city."],
    [{ postalCode: "6813" }, "Enter a 5-digit ZIP code, like 68132."],
    [{ postalCode: "ABCDE" }, "Enter a 5-digit ZIP code, like 68132."],
    [{ acceptTerms: false }, "Agree to the Terms of Service and Privacy Policy to continue."],
  ])("rejects %j", (patch, message) => {
    expect(firstError(OnboardingSchema.safeParse({ ...valid, ...patch }))).toBe(message);
  });
});
