import { onboardingUrl, safeNextPath, signInUrl } from "./redirect";

describe("safeNextPath", () => {
  it.each([
    ["/activity", "/activity"],
    ["/listings/abc?from=2026-11-28#book", "/listings/abc?from=2026-11-28#book"],
    ["/book/x/review?handoff=delivery", "/book/x/review?handoff=delivery"],
  ])("keeps same-origin path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    "https://evil.example/steal",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "activity",
    "/%0d%0aSet-Cookie:x",
    "/\nfoo",
    "/auth/callback?code=1",
    "/sign-in",
    "",
  ])("rejects %j", (input) => {
    expect(safeNextPath(input, "/fallback")).toBe("/fallback");
  });

  it("normalises dot segments without leaving the origin", () => {
    expect(safeNextPath("/a/../../owner")).toBe("/owner");
  });
});

describe("signInUrl / onboardingUrl", () => {
  it("carries a safe return URL and error code", () => {
    expect(signInUrl("/owner?tab=bids", "link_expired")).toBe(
      "/sign-in?next=%2Fowner%3Ftab%3Dbids&error=link_expired",
    );
    expect(signInUrl("https://evil.example")).toBe("/sign-in");
  });

  it("doesn't loop back into onboarding", () => {
    expect(onboardingUrl("/onboarding?x=1")).toBe("/onboarding");
    expect(onboardingUrl("/activity")).toBe("/onboarding?next=%2Factivity");
  });
});
