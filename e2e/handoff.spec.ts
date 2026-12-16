import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Pickup handoff (Phase 8a) as the renter, against the mock Supabase. The mock stands in for the
// SECURITY DEFINER functions; the real rules (who may show or enter a PIN, windows, holds, refunds)
// are covered by supabase/tests/handoff.test.ts and no-show-refunds.test.ts.

const EMAIL = "renter@example.com";
const LISTING = "5eed0000-0000-4000-8000-000000000001";
const BOOKING = "80000000-0000-4000-8000-000000000001";
const LEG = "81000000-0000-4000-8000-000000000001";
const RETURN_LEG = "81000000-0000-4000-8000-000000000002";

const iso = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const detail = {
  id: BOOKING,
  listingId: LISTING,
  listingTitle: "Folding tables",
  photoPath: null,
  ownerName: "Olivia O.",
  status: "ready",
  paymentStatus: "paid",
  expiresAt: null,
  confirmedAt: "2099-01-01T00:00:00Z",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  quantity: 2,
  handoff: "pickup",
  windows: [],
  isAuction: false,
  nextAction: "prepare_handoff",
  needsWindows: false,
  breakdown: {
    rentalCents: 5000,
    discountCents: 0,
    serviceFeeCents: 500,
    deliveryCents: 0,
    installationCents: 0,
    protectionCents: 0,
    taxCents: 390,
    totalCents: 5890,
  },
  holdCents: 15000,
  extras: { protection: false, installation: false, deliveryType: null },
  pickup: {
    area: "Near Memorial Park",
    addressVisible: true,
    address: { street: "742 Evergreen Terrace", unit: null, city: "Omaha", region: "NE", postalCode: "68132" },
  },
  deliveryAddress: null,
};

const leg = (id: string, kind: "pickup" | "return", over: Record<string, unknown> = {}) => ({
  id,
  leg: kind,
  mode: "self",
  status: "scheduled",
  windowStart: iso(-10),
  windowEnd: iso(50),
  youGive: false,
  youReceive: kind === "pickup",
  youTravel: false,
  onMyWayAt: null,
  youArrivedAt: null,
  otherArrivedAt: null,
  completedAt: null,
  completedVia: null,
  ownerMissedAt: null,
  pin: null,
  reschedule: null,
  actions: ["arrived", "propose_reschedule"],
  ...over,
});

const handoff = {
  bookingId: BOOKING,
  status: "ready",
  role: "renter",
  timezone: "UTC",
  needsWindows: false,
  noShowParty: null,
  reviewEndsAt: null,
  damageReportedAt: null,
  conditionFlagEndsAt: null,
  hold: { status: "authorized", amountCents: 15000, actionDeadline: null, renewalFailedAt: null },
  actions: [],
  legs: [
    leg(LEG, "pickup"),
    leg(RETURN_LEG, "return", {
      windowStart: iso(60 * 24 * 2),
      windowEnd: iso(60 * 24 * 2 + 60),
      youReceive: false,
      youGive: true,
      actions: ["propose_reschedule"],
    }),
  ],
};

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

for (const kind of ["zero", "waived"] as const) {
  test(`confirms an instant ${kind} extension`, async ({ page, request }) => {
    const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
    await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
    await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
    await request.post(`${MOCK}/__mock/extension`, { data: {
      bookingId: BOOKING,
      quote: {
        extraDays: 1, rentalCents: kind === "waived" ? 25 : 0, serviceFeeCents: 0,
        totalCents: kind === "waived" ? 25 : 0, chargeCents: 0, waivedCents: kind === "waived" ? 25 : 0,
        chargeClass: kind, approvalRequired: false, timezone: "UTC",
        windows: [
          { start: "2099-03-13T10:00:00Z", end: "2099-03-13T11:00:00Z", deliverySlotId: null,
            full: kind === "zero", sameTime: true },
          { start: "2099-03-13T11:00:00Z", end: "2099-03-13T12:00:00Z", deliverySlotId: null,
            full: false, sameTime: false },
        ],
      },
    } });
    await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
    await page.getByRole("button", { name: "Extend rental" }).click();
    const dialog = page.getByRole("dialog", { name: "Extend your rental" });
    await dialog.getByLabel("New return date").fill("2099-03-13");
    const original = dialog.getByRole("radio", { name: /10am/ });
    if (kind === "zero") {
      await expect(original).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "Confirm extension" })).toBeDisabled();
      await dialog.getByRole("radio", { name: /^11am/ }).click();
    } else {
      await expect(original).toBeChecked();
      await expect(dialog.getByText("The $0.25 total is waived.")).toBeVisible();
    }
    await expect(dialog.getByText("What happens")).toBeVisible();
    await dialog.getByRole("button", { name: "Confirm extension" }).click();
    await expect(page.getByText("Your return date has been updated.")).toBeVisible();
    await expect(page.getByText(/Mar 10.*Mar 13.*units/)).toBeVisible();
  });
}

test("pays for an instant charged extension through mock Checkout", async ({ page, request }) => {
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
  await request.post(`${MOCK}/__mock/extension`, { data: {
    bookingId: BOOKING,
    quote: {
      extraDays: 1, rentalCents: 3900, serviceFeeCents: 400, totalCents: 4300,
      chargeCents: 4300, waivedCents: 0, chargeClass: "charge", approvalRequired: false,
      timezone: "UTC",
      windows: [{
        start: "2099-03-13T10:00:00Z", end: "2099-03-13T11:00:00Z", deliverySlotId: null,
        full: false, sameTime: true,
      }],
    },
  } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await page.getByRole("button", { name: "Extend rental" }).click();
  const dialog = page.getByRole("dialog", { name: "Extend your rental" });
  await dialog.getByLabel("New return date").fill("2099-03-13");
  await expect(dialog.getByRole("button", { name: "Pay $43.00" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Pay $43.00" }).click();
  await expect(page.getByRole("heading", { name: "Mock Stripe Checkout" })).toBeVisible();
  await expect(page.getByTestId("stripe-amount")).toHaveText("Pay $43.00");
  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page.getByText(/Mar 10.*Mar 13.*units/)).toBeVisible();

  const stripeState = await (await request.get(`${MOCK}/__mock/stripe/state`)).json() as {
    sessions: { metadata: Record<string, string>; paymentIntentMetadata: Record<string, string> }[];
  };
  expect(stripeState.sessions[0]).toMatchObject({
    metadata: { kind: "extension", extension_id: expect.any(String), booking_id: BOOKING },
    paymentIntentMetadata: { kind: "extension", extension_id: expect.any(String), booking_id: BOOKING },
  });
});

test("owner approves a paid extension before Checkout and the webhook updates the return date", async ({ page, request, browser }) => {
  const { id: renterId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await seedUser(request, { email: "owner@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: renterId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/cancel`, { data: {
    bookingId: BOOKING,
    quote: {},
    ownerRow: {
      id: BOOKING, public_code: null, terms_version: null, listing_id: LISTING,
      status: "ready", start_date: detail.startDate, end_date: detail.endDate,
      quantity: detail.quantity, listings: { title: detail.listingTitle },
    },
  } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
  await request.post(`${MOCK}/__mock/extension`, { data: {
    bookingId: BOOKING,
    quote: {
      extraDays: 1, rentalCents: 3900, serviceFeeCents: 400, totalCents: 4300,
      chargeCents: 4300, waivedCents: 0, chargeClass: "charge", approvalRequired: true,
      timezone: "UTC",
      windows: [{
        start: "2099-03-13T10:00:00Z", end: "2099-03-13T11:00:00Z", deliverySlotId: null,
        full: false, sameTime: true,
      }],
    },
  } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await page.getByRole("button", { name: "Extend rental" }).click();
  const dialog = page.getByRole("dialog", { name: "Extend your rental" });
  await dialog.getByLabel("New return date").fill("2099-03-13");
  await dialog.getByRole("button", { name: "Request extension" }).click();
  await expect(page.getByText("Waiting for the owner to respond.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay $43.00" })).toHaveCount(0);

  await request.post(`${MOCK}/__mock/handoff/patch`, { data: { bookingId: BOOKING, patch: { role: "owner" } } });
  const ownerContext = await browser.newContext({ baseURL: `http://127.0.0.1:${process.env.PORT ?? 3100}` });
  const ownerPage = await ownerContext.newPage();
  await signInWithEmailCode(ownerPage, request, "owner@example.com", `/bookings/${BOOKING}`);
  await ownerPage.getByRole("button", { name: "Approve extension" }).click();
  await ownerPage.getByRole("dialog", { name: "Approve this extension?" })
    .getByRole("button", { name: "Approve extension" }).click();
  await expect(ownerPage.getByText("The extension was approved.")).toBeVisible();
  await ownerContext.close();

  await request.post(`${MOCK}/__mock/handoff/patch`, { data: { bookingId: BOOKING, patch: { role: "renter" } } });
  await expect(page.getByRole("button", { name: "Pay $43.00" })).toBeVisible();
  await request.post(`${MOCK}/__mock/stripe/defer`, { data: { on: true } });
  await page.getByRole("button", { name: "Pay $43.00" }).click();
  await expect(page.getByTestId("stripe-amount")).toHaveText("Pay $43.00");
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(page.getByRole("status").getByText("Confirming payment…")).toBeVisible();
  await expect(page.getByText(/Mar 10.*Mar 12.*units/)).toBeVisible();
  await expect(page.getByText(/Mar 10.*Mar 13.*units/)).toHaveCount(0);
  const delivery = await request.post(`${MOCK}/__mock/stripe/deliver`);
  expect(await delivery.json()).toEqual({ delivered: 1 });
  await expect(page.getByText(/Mar 10.*Mar 13.*units/)).toBeVisible();
  await expect(page.getByText("Confirming payment…")).toHaveCount(0);
  const stripe = await (await request.get(`${MOCK}/__mock/stripe/state`)).json() as {
    deliveries: { status: number; body: { outcome: string } }[];
  };
  expect(stripe.deliveries).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: 200 }),
  ]));
});

test("extension dialog works with keyboard and reduced motion on a 375px screen", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
  await request.post(`${MOCK}/__mock/extension`, { data: {
    bookingId: BOOKING,
    quote: { extraDays: 1, rentalCents: 0, serviceFeeCents: 0, totalCents: 0, chargeCents: 0,
      waivedCents: 0, chargeClass: "zero", approvalRequired: false, timezone: "UTC", windows: [
        { start: "2099-03-13T10:00:00Z", end: "2099-03-13T11:00:00Z", deliverySlotId: null,
          full: false, sameTime: true },
      ] },
  } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await page.getByRole("button", { name: "Extend rental" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Extend your rental" });
  await dialog.getByLabel("New return date").fill("2099-03-13");
  await expect(dialog.getByRole("radio")).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const button of await dialog.getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
  }
  await expectNoA11yViolations(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("sends a running-late update", async ({ page, request }) => {
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
  await request.post(`${MOCK}/__mock/messaging`, { data: { bookingId: BOOKING, thread: { messages: [] } } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await page.getByRole("button", { name: "Running late" }).click();
  await page.getByLabel("30 min", { exact: true }).check();
  await page.getByLabel("Note (optional)").fill("Traffic is slow.");
  await page.getByRole("button", { name: "Send update" }).click();
  await expect(page.getByText("Your update was sent.")).toBeVisible();
  await page.goto(`/bookings/${BOOKING}/messages`);
  await expect(page.getByTestId("message").getByText("Running 30 minutes late. Traffic is slow.")).toBeVisible();
});

test("running-late dialog supports keyboard and reduced motion at 375px", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);

  const trigger = page.getByRole("button", { name: "Running late" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Let them know" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("radio").first()).toBeFocused();
  await page.keyboard.press("Space");
  await expect(dialog.getByRole("radio").first()).toBeChecked();
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  for (const label of await dialog.locator("fieldset label").all()) {
    const box = await label.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
  }
  for (const button of await dialog.getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
  }
  await expectNoA11yViolations(page);

  await dialog.getByRole("button", { name: "Send update" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Your update was sent.")).toBeVisible();
});

test("renter arrives, shows the PIN, then accepts the condition", async ({ page, request }) => {
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state: handoff } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await waitForHeader(page);

  const panel = page.getByTestId("handoff-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByText("Ready for pickup").first()).toBeVisible();
  await expect(panel.getByTestId("hold-status")).toContainText("security hold is in place");
  await expect(panel.getByTestId("leg-pickup-window")).toContainText(/\d/);
  // Return actions aren't offered before the pickup is done; the PIN needs an arrival first.
  await expect(panel.getByRole("button", { name: "Show my PIN" })).toHaveCount(0);
  const checklist = panel.getByTestId("pickup-checklist");
  await expect(checklist).toBeVisible();
  await expect(checklist.getByRole("button", { name: "Show my PIN" })).toHaveCount(0);
  await expectNoA11yViolations(page);

  await panel.getByRole("button", { name: "I've arrived" }).click();
  await expect(panel.getByRole("button", { name: "Show my PIN" })).toHaveCount(0);
  await checklist.getByLabel("1. Check the item works").check();
  await expect(panel.getByRole("button", { name: "Show my PIN" })).toHaveCount(0);
  await checklist.getByLabel("2. Check it matches the owner's condition photos").check();
  await panel.getByRole("button", { name: "Show my PIN" }).click();
  await expect(panel.getByTestId("pin-code")).toHaveText("123456");
  await expect(panel.getByRole("img", { name: "QR code with your PIN" })).toBeVisible();

  // The owner enters the PIN: the pickup completes and the renter gets the accept/flag window.
  await request.post(`${MOCK}/__mock/handoff/patch`, {
    data: {
      bookingId: BOOKING,
      patch: { status: "in_progress", actions: ["respond_condition"], conditionFlagEndsAt: iso(15) },
      leg: {
        leg: "pickup",
        patch: { status: "completed", completedAt: iso(0), completedVia: "pin", pin: null, actions: [] },
      },
    },
  });
  await page.reload();
  await expect(panel.getByTestId("leg-pickup-done")).toContainText("with the PIN");
  const respond = page.getByTestId("respond-condition");
  await expect(respond).toContainText("Does the item look right?");
  await expect(respond.getByRole("button", { name: "Flag a problem" })).toBeVisible();
  await respond.getByRole("button", { name: "Looks good" }).click();
  await expect(respond).toHaveCount(0);
  await expectNoA11yViolations(page);
});
