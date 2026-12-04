import { staffSignInUrl } from "./redirect";
import {
  isAuthPage,
  isProtectedPath,
  isStaffAuthPage,
  isStaffPath,
  needsSessionCheck,
  requiresOnboarding,
} from "./routes";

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
      "/admin",
      "/control/fees",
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
      "/admin/sign-in",
      "/control/sign-in",
    ]) {
      expect(isProtectedPath(p)).toBe(false);
    }
  });

  it("requires onboarding only in customer account areas", () => {
    expect(requiresOnboarding("/activity")).toBe(true);
    expect(requiresOnboarding("/onboarding")).toBe(false);
    expect(requiresOnboarding("/search")).toBe(false);
    expect(requiresOnboarding("/admin")).toBe(false);
    expect(requiresOnboarding("/control/fees")).toBe(false);
  });

  it("keeps the staff sign-in page outside the protected set but session-aware", () => {
    expect(isStaffPath("/admin")).toBe(true);
    expect(isStaffPath("/control/fees")).toBe(true);
    expect(isStaffPath("/sign-in")).toBe(false);
    expect(isStaffAuthPage("/admin/sign-in")).toBe(true);
    expect(isStaffAuthPage("/control/sign-in")).toBe(true);
    expect(isAuthPage("/admin/sign-in")).toBe(false);
    expect(needsSessionCheck("/admin/sign-in")).toBe(true);
    expect(needsSessionCheck("/control/sign-in")).toBe(true);
    expect(staffSignInUrl("/admin")).toBe("/admin/sign-in?next=%2Fadmin");
    expect(staffSignInUrl("/control")).toBe("/control/sign-in?next=%2Fcontrol");
    expect(needsSessionCheck("/control")).toBe(true);
    expect(needsSessionCheck("/listings/abc")).toBe(false);
  });
});
