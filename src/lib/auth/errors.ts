/**
 * Every auth failure the UI can show. Codes travel in `/sign-in?error=` (from the callback and
 * confirm routes) or come from client calls; messages are the single source of user-facing copy.
 */
export const AUTH_ERRORS = {
  captcha_required: {
    title: "Complete the security check",
    description: "Please complete the security check and try again.",
    tone: "error",
  },
  disposable_email: {
    title: "Please use a permanent email address.",
    description: "Disposable email addresses can't be used for new accounts.",
    tone: "error",
  },
  oauth_cancelled: {
    title: "Sign-in was cancelled",
    description: "No problem. Choose a sign-in option to try again.",
    tone: "info",
  },
  oauth_failed: {
    title: "We couldn't sign you in",
    description: "The provider didn't complete sign-in. Try again or use another option.",
    tone: "error",
  },
  provider_email_missing: {
    title: "Your account didn't share an email address",
    description: "YBuy needs a verified email. Allow email access, or sign in with email instead.",
    tone: "error",
  },
  account_exists: {
    title: "This email already has a YBuy account",
    description:
      "Sign in the way you did before. Once you're in, the new provider links to the same account automatically when its email is verified.",
    tone: "warning",
  },
  link_expired: {
    title: "That sign-in link has expired",
    description: "Each link works once and expires after an hour. Request a new one below.",
    tone: "warning",
  },
  link_invalid: {
    title: "That link isn't valid",
    description:
      "It may have been used already or opened in a different browser. Request a new one.",
    tone: "warning",
  },
  code_invalid: {
    title: "That code didn't work",
    description: "Check the 6-digit code in your latest email, or request a new one.",
    tone: "error",
  },
  rate_limited: {
    title: "Too many attempts",
    description: "Please wait a minute before trying again.",
    tone: "warning",
  },
  email_invalid: {
    title: "Check your email address",
    description: "Enter an address like name@example.com.",
    tone: "error",
  },
  email_in_use: {
    title: "That email is already in use",
    description:
      "Another YBuy account uses this address. Sign in with it instead, or use a different email.",
    tone: "error",
  },
  session_failed: {
    title: "We couldn't finish signing you in",
    description: "Please try again. If it keeps happening, clear cookies for this site.",
    tone: "error",
  },
  auth_unavailable: {
    title: "Sign-in is temporarily unavailable",
    description: "We can't reach our sign-in service right now. Please try again shortly.",
    tone: "error",
  },
  network: {
    title: "You appear to be offline",
    description: "Check your connection and try again.",
    tone: "error",
  },
  unknown: {
    title: "Something went wrong",
    description: "Please try again.",
    tone: "error",
  },
} as const satisfies Record<
  string,
  { title: string; description: string; tone: "info" | "warning" | "error" }
>;

export type AuthErrorCode = keyof typeof AUTH_ERRORS;

export function isAuthErrorCode(value: unknown): value is AuthErrorCode {
  return typeof value === "string" && Object.hasOwn(AUTH_ERRORS, value);
}

/** Maps an OAuth error redirect (`?error=…&error_description=…`) to a code. */
export function fromOAuthRedirect(error: string | null, description: string | null): AuthErrorCode {
  const desc = (description ?? "").toLowerCase();
  if (desc.includes("please use a permanent email address")) return "disposable_email";
  if (error === "access_denied" || desc.includes("cancel") || desc.includes("denied")) {
    return "oauth_cancelled";
  }
  if (desc.includes("email") && (desc.includes("missing") || desc.includes("getting user email"))) {
    return "provider_email_missing";
  }
  return "oauth_failed";
}

type SupabaseLikeError = { status?: number; code?: string; message?: string; name?: string };

/** Maps a Supabase Auth error (or a thrown fetch error) to a code. */
export function fromSupabaseError(err: unknown): AuthErrorCode {
  if (err instanceof TypeError) return "network";
  const e = (err ?? {}) as SupabaseLikeError;
  const code = e.code ?? "";
  const msg = (e.message ?? "").toLowerCase();
  if (msg.includes("please use a permanent email address")) return "disposable_email";
  if (code === "captcha_failed") return "captcha_required";
  if (
    e.status === 429 ||
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit"
  ) {
    return "rate_limited";
  }
  if (code === "otp_expired" || msg.includes("expired")) return "link_expired";
  if (code === "email_address_invalid" || code === "validation_failed") return "email_invalid";
  if (
    code === "email_exists" ||
    code === "user_already_exists" ||
    msg.includes("already been registered")
  ) {
    return "email_in_use";
  }
  if (
    code === "bad_code_verifier" ||
    code === "flow_state_not_found" ||
    code === "flow_state_expired"
  ) {
    return "link_invalid";
  }
  if (code === "otp_disabled" || code === "provider_disabled") return "auth_unavailable";
  if ((e.status ?? 0) >= 500) return "auth_unavailable";
  return "unknown";
}
