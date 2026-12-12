import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, seedUser, signInWithEmailCode, solidPng, waitForHeader } from "./helpers";

// Booking messages (Phase 8b) against the mock Supabase. The mock stands in for the SECURITY
// DEFINER functions; parties, redaction, rate limit and unread rules are covered by
// supabase/tests/messaging.test.ts and src/lib/messaging/redact.test.ts.

const EMAIL = "renter@example.com";
const BOOKING = "80000000-0000-4000-8000-000000000002";
const PAGE = `/bookings/${BOOKING}/messages`;

test.beforeEach(async ({ request }) => {
  await resetMock(request);
  await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/messaging`, {
    data: {
      bookingId: BOOKING,
      thread: {
        unread: 1,
        messages: [
          {
            id: 1,
            body: "The tables are in the garage.",
            redacted: false,
            createdAt: "2099-01-01T10:00:00Z",
            mine: false,
            role: "owner",
            senderName: "Olivia",
          },
        ],
      },
    },
  });
});

test("shows role labels, hides phone numbers and keeps dates", async ({ page, request }) => {
  await signInWithEmailCode(page, request, EMAIL, PAGE);
  await waitForHeader(page);

  const thread = page.getByTestId("thread");
  await expect(thread).toContainText("Phone numbers are hidden");
  await expect(thread.getByTestId("message")).toHaveCount(1);
  await expect(thread.getByTestId("message").first()).toContainText("Owner");
  await expectNoA11yViolations(page);

  const box = page.getByLabel("Message the owner");
  await box.fill("Text me on +1 (555) 123-4567");
  await expect(thread).toContainText("Phone numbers are hidden before sending.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const mine = thread.getByTestId("message").nth(1);
  await expect(mine).toContainText("[phone hidden]");
  await expect(mine).toContainText("A phone number was hidden.");
  await expect(mine).not.toContainText("555");

  await box.fill("Pickup 2026-12-05 at 9");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const dated = thread.getByTestId("message").nth(2);
  await expect(dated).toContainText("2026-12-05");
  await expect(dated).not.toContainText("phone number was hidden");
});

test("reports the other person's message, not your own", async ({ page, request }) => {
  await signInWithEmailCode(page, request, EMAIL, PAGE);
  await waitForHeader(page);

  const thread = page.getByTestId("thread");
  await thread.getByRole("button", { name: "Report message" }).click();
  await page.getByLabel(/Details/).fill("Rude");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(thread.getByText("Report sent to Trust & Safety.")).toBeVisible();
  const { reports } = (await (await request.get(`${MOCK}/__mock/safety`)).json()) as {
    reports: { target_type: string; target_id: string; details: string }[];
  };
  expect(reports).toContainEqual({ target_type: "message", target_id: "1", reason: "scam_fraud", details: "Rude" });

  await page.getByLabel("Message the owner").fill("Thanks");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(thread.getByTestId("message")).toHaveCount(2);
  await expect(thread.getByRole("button", { name: "Report message" })).toHaveCount(1);
});

test("sends with Enter, shows seen receipts and attaches a photo", async ({ page, request }) => {
  await signInWithEmailCode(page, request, EMAIL, PAGE);
  const thread = page.getByTestId("thread");
  await page.getByLabel("Message the owner").fill("See you soon");
  await page.getByLabel("Message the owner").press("Enter");
  await expect(thread.getByText("Delivered")).toBeVisible();
  await request.post(`${MOCK}/__mock/messaging/seen`, { data: { bookingId: BOOKING } });
  await page.reload();
  await expect(thread.getByText(/Seen/)).toBeVisible();
  const status = await page.evaluate(async () => (await fetch("/api/messages/90000000-0000-4000-8000-000000000001/read", { method: "POST" })).status);
  expect(status).toBe(200);
  await page.getByLabel("Choose a photo").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: solidPng(300, 300) });
  await expect(thread.getByRole("img", { name: "Photo sent in this conversation" })).toBeVisible();
});

test("a booking without a thread shows the closed message", async ({ page, request }) => {
  await signInWithEmailCode(page, request, EMAIL, `/bookings/80000000-0000-4000-8000-0000000000ff/messages`);
  await waitForHeader(page);
  await expect(page.getByText("Messages open once the booking is paid.")).toBeVisible();
});
