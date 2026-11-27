import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Notifications and preferences (Phase 8b) against the mock Supabase. Event mapping, critical
// emails, priority and preference rules are covered by supabase/tests/notifications.test.ts.

const EMAIL = "renter@example.com";
const BOOKING = "80000000-0000-4000-8000-000000000003";

const item = (id: number, title: string, readAt: string | null = null) => ({
  id,
  type: "booking_update",
  bookingId: BOOKING,
  title,
  body: "Open the booking for details.",
  listingTitle: "Folding tables",
  readAt,
  createdAt: "2099-01-01T10:00:00Z",
});

const prefs = [
  { type: "no_show", label: "No-show outcomes", description: "A handoff was marked as missed.", critical: true, inApp: true, email: true },
  { type: "booking_update", label: "Booking updates", description: "Confirmed, ready, completed.", critical: false, inApp: true, email: false },
];

test.beforeEach(async ({ request }) => {
  await resetMock(request);
  await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/notifications`, {
    data: { items: [item(2, "Ready for handoff"), item(1, "Booking confirmed"), item(0, "Older update", "2098-12-31T00:00:00Z")], prefs },
  });
});

test("the header count follows what is read", async ({ page, request }) => {
  await signInWithEmailCode(page, request, EMAIL, "/notifications");
  await waitForHeader(page);

  const bell = page.getByRole("banner").getByRole("link", { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
  const list = page.getByTestId("notifications");
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expectNoA11yViolations(page);

  await list.getByRole("listitem").first().getByRole("button", { name: "Mark read" }).click();
  await expect(bell).toHaveAccessibleName("Notifications, 1 unread");

  await page.getByRole("button", { name: "Mark all read" }).click();
  await expect(bell).toHaveAccessibleName("Notifications");
  await expect(page.getByRole("button", { name: "Mark all read" })).toHaveCount(0);
});

test("critical alerts are locked on; other types can be turned off", async ({ page, request }) => {
  await signInWithEmailCode(page, request, EMAIL, "/notifications");
  await waitForHeader(page);

  const critical = page.getByRole("switch", { name: "No-show outcomes" });
  await expect(critical).toBeChecked();
  await expect(critical).toBeDisabled();
  await expect(page.getByText("Always on, also by email.")).toBeVisible();

  const optional = page.getByRole("switch", { name: "Booking updates" });
  await expect(optional).toBeChecked();
  await optional.click();
  await expect(optional).not.toBeChecked();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Booking updates" })).not.toBeChecked();
});

test("an empty list says so", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/notifications`, { data: { items: [], prefs } });
  await signInWithEmailCode(page, request, EMAIL, "/notifications");
  await waitForHeader(page);
  await expect(page.getByText("Nothing yet")).toBeVisible();
});
