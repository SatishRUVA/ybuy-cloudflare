// TODO-REMOVE: dev-only mock session, used only when NEXT_PUBLIC_DEV_MOCK_SESSION=1 in `next dev`.
// The marker below lets scripts/verify-dev-mock-guard.mjs prove it never ships in a production build.
import type { SignedInViewer } from "@/lib/api/schemas/viewer";

export const DEV_MOCK_SESSION_MARKER = "ybuy-dev-mock-session-do-not-ship";

export const devMockViewer: SignedInViewer = {
  status: "signed-in",
  user: { id: DEV_MOCK_SESSION_MARKER, displayName: "Dev Mock User", avatarUrl: null },
  mode: "renting",
  onboardingComplete: true,
  unread: { messages: 2, notifications: 5 },
  unpaidBalanceCents: 0,
};
