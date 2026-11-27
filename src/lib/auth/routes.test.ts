import { isAuthPage, isProtectedPath, needsSessionCheck, requiresOnboarding } from "./routes";

describe("route rules", () => {
  it("protects account areas but not public browsing", () => {
    for (const p of [
      "/activity",
      "/owner",
      "/owner/listings/new/photos",
      "/account",
      "/onboarding",
      "/book/a/review",
      "/requests/new",
    ]) {
      expect(isProtectedPath(p)).toBe(true);
    }
    for (const p of [
      "/",
      "/search",
      "/listings/abc",
      "/listings/abc/bid",
      "/bids",
      "/help",
      "/sign-in",
      "/ownership",
    ]) {
      expect(isProtectedPath(p)).toBe(false);
    }
  });

  it("requires onboarding everywhere protected except onboarding itself", () => {
    expect(requiresOnboarding("/activity")).toBe(true);
    expect(requiresOnboarding("/onboarding")).toBe(false);
    expect(requiresOnboarding("/search")).toBe(false);
  });

  it("only checks the session where it matters", () => {
    expect(isAuthPage("/sign-in")).toBe(true);
    expect(needsSessionCheck("/sign-in")).toBe(true);
    expect(needsSessionCheck("/listings/abc")).toBe(false);
  });
});
