import { expect, test } from "@playwright/test";
import { MOCK, resetMock, seedUser, signInWithEmailCode } from "./helpers";
import { expectNoA11yViolations } from "./a11y";

const BOOKING = "80000000-0000-4000-8000-000000000002";
const LISTING = "5eed0000-0000-4000-8000-000000000004";
const RENTER_LISTING = "5eed0000-0000-4000-8000-000000000001";
const REQUEST = "70000000-0000-4000-8000-000000000001";
const RENTER = "renter@example.com";

test.beforeEach(async ({ request }) => {
  await resetMock(request);
  const owner = await seedUser(request, { email: "owner@example.com", name: "Olivia Owner", onboarded: true });
  const renter = await seedUser(request, { email: RENTER, onboarded: true });
  await request.post(`${MOCK}/__mock/safety`, { data: {
    listingOwners: { [LISTING]: owner.id, [RENTER_LISTING]: renter.id },
    requestOwners: { [REQUEST]: owner.id },
  } });
  await request.post(`${MOCK}/__mock/messaging`, { data: {
    bookingId: BOOKING,
    thread: {
      otherUserId: owner.id,
      otherName: "Olivia",
      listingTitle: "Extension ladder",
      messages: [{ id: 1, body: "Pickup is at noon.", redacted: false,
        createdAt: "2099-01-01T10:00:00Z", mine: false, role: "owner", senderName: "Olivia" }],
    },
  } });
});

test("report and block a person, hide their listing, and keep message history without a composer", async ({ page, request }) => {
  const users = await (await request.get(`${MOCK}/__mock/state`)).json() as { users: { id: string; email: string }[] };
  const owner = users.users.find((user) => user.email === "owner@example.com")!;
  await signInWithEmailCode(page, request, RENTER, `/users/${owner.id}`);
  await expect(page.getByText("Email verified")).toBeVisible();
  await expect(page.getByRole("link", { name: "Extension ladder" })).toBeVisible();

  await page.getByRole("button", { name: "Report person" }).click();
  await page.getByLabel(/Details/).fill("Repeated unwanted contact");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByText("Report sent to Trust & Safety.")).toBeVisible();

  await page.getByRole("button", { name: "Block", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Block Olivia/ });
  await expect(dialog.getByRole("link", { name: "booking for Extension ladder" })).toHaveAttribute("href", `/bookings/${BOOKING}`);
  await dialog.getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByText("Olivia O. is blocked.")).toBeVisible();

  await page.goto("/search?q=Extension%20ladder");
  await expect(page.getByRole("heading", { name: "No items match" })).toBeVisible();
  await page.goto(`/bookings/${BOOKING}/messages`);
  await expect(
    page.getByTestId("thread").getByTestId("message").getByText("Pickup is at noon.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("You can't contact this person.")).toBeVisible();
  await expect(page.getByLabel("Message the owner")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Unblock this person" })).toHaveAttribute("href", "/account?section=blocked");
});

test("a blocked pair cannot send messages, book, or reply to a request", async ({ page, request }) => {
  const users = await (await request.get(`${MOCK}/__mock/state`)).json() as { users: { id: string; email: string }[] };
  const owner = users.users.find((user) => user.email === "owner@example.com")!;
  await signInWithEmailCode(page, request, RENTER, `/users/${owner.id}`);
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await page.getByRole("dialog", { name: /Block Olivia/ }).getByRole("button", { name: "Block", exact: true }).click();
  await expect(page.getByText("Olivia O. is blocked.")).toBeVisible();

  const results = await page.evaluate(async ({ booking, requestId, listing }) => {
    const post = async (url: string, data: object) => {
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
      });
      return { status: response.status, body: await response.json() };
    };
    return {
      message: await post(`/api/bookings/${booking}/messages`, { body: "Hello" }),
      reply: await post(`/api/requests/${requestId}/reply`, { listingId: listing, message: "I can help" }),
    };
  }, { booking: BOOKING, requestId: REQUEST, listing: RENTER_LISTING });
  expect(results.message.status).toBe(403);
  expect(results.reply.status).toBe(403);

  await page.goto(`/book/${LISTING}/review?start=2027-03-10&end=2027-03-11&qty=1&handoff=pickup`);
  await expect(page.getByRole("heading", { name: "Review your booking" })).toBeVisible();
  const bookingResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/bookings") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Continue to payment" }).click();
  const response = await bookingResponse;
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ error: "blocked_pair" });
  await expect(page.getByRole("heading", { name: "Mock Stripe Checkout" })).toHaveCount(0);
  expect(await (await request.get(`${MOCK}/__mock/bookings`)).json()).toEqual([]);
});

test("safety guidance and navigation work at phone and desktop widths", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/help");
    await page.getByRole("link", { name: /Safety center/ }).click();
    await expect(page).toHaveURL(/\/safety$/);
    for (const title of [
      "Before you meet", "At pickup", "If something goes wrong",
      "How protection works", "Report or block someone",
    ]) await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText(/call 911 first/i)).toBeVisible();
    await expect(page.getByRole("link", { name: "Blocked people" })).toHaveAttribute("href", "/account?section=blocked");
    await expect(page.getByRole("link", { name: "Contact support" })).toHaveAttribute("href", "/help#contact");
    await expect(page.getByRole("link", { name: "Safety", exact: true })).toHaveAttribute("href", "/safety");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await expectNoA11yViolations(page);
  }
});

test("safety and home describe card payments and optional protection accurately", async ({ page }) => {
  await page.goto("/safety");
  await expect(page.getByText(/Owners receive payouts through Stripe/)).toBeVisible();
  await expect(page.getByText(/Optional damage protection is offered for eligible items/)).toBeVisible();
  await page.goto("/");
  await expect(page.getByText("Owners receive payouts through Stripe.", { exact: true })).toBeVisible();
  await expect(page.getByText("Optional damage protection", { exact: true })).toBeVisible();
});
