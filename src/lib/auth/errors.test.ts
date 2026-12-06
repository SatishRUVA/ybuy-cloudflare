import { AUTH_ERRORS, fromOAuthRedirect, fromSupabaseError, isAuthErrorCode } from "./errors";

describe("auth error mapping", () => {
  it("maps a cancelled OAuth consent screen", () => {
    expect(fromOAuthRedirect("access_denied", "User cancelled login")).toBe("oauth_cancelled");
  });

  it("maps a provider that shared no email", () => {
    expect(
      fromOAuthRedirect("server_error", "Error getting user email from external provider"),
    ).toBe("provider_email_missing");
  });

  it("reports disposable-domain rejection from an OAuth signup", () => {
    expect(fromOAuthRedirect("access_denied", "Please use a permanent email address.")).toBe("disposable_email");
  });

  it("falls back to a generic OAuth failure", () => {
    expect(fromOAuthRedirect("server_error", "Unexpected")).toBe("oauth_failed");
  });

  it.each([
    [{ status: 429, code: "over_email_send_rate_limit" }, "rate_limited"],
    [
      { status: 403, code: "otp_expired", message: "Email link is invalid or has expired" },
      "link_expired",
    ],
    [{ status: 422, code: "email_exists" }, "email_in_use"],
    [{ status: 400, code: "email_address_invalid" }, "email_invalid"],
    [{ status: 400, code: "flow_state_not_found" }, "link_invalid"],
    [{ status: 503 }, "auth_unavailable"],
    [new TypeError("Failed to fetch"), "network"],
    [{ status: 400, code: "something_new" }, "unknown"],
  ])("maps %j to %s", (err, code) => {
    expect(fromSupabaseError(err)).toBe(code);
  });

  it("only accepts known codes from the URL", () => {
    expect(isAuthErrorCode("link_expired")).toBe(true);
    expect(isAuthErrorCode("constructor")).toBe(false);
    expect(isAuthErrorCode("<script>")).toBe(false);
    expect(Object.keys(AUTH_ERRORS).length).toBeGreaterThan(10);
  });
});
