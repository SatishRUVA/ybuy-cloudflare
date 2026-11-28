import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, seedUser, signInWithEmailCode } from "./helpers";

// Mock fixtures (e2e/mock-supabase/server.mjs): fee 10%, tax 7% on rental + fee (delivery,
// installation and protection untaxed), protection 10% of rental, hold $15, trip fee $15.
const lid = (n: number) => `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DRILL = lid(1); // $15/day, 3 units, pickup only
const TABLES = lid(9); // $30/day, 3 units, delivery, installation $10, 10% round-trip discount

const review = (id: string, qs: Record<string, string>) =>
  `/book/${id}/review?${new URLSearchParams(qs)}`;
const PICKUP_URL = review(DRILL, {
  start: "2027-03-10",
  end: "2027-03-11",
  qty: "1",
  handoff: "pickup",
});
const DELIVERY_URL = review(TABLES, {
  start: "2027-03-10",
  end: "2027-03-11",
  qty: "3",
  handoff: "delivery",
});

const total = (page: Page) => page.getByTestId("review-total");
const cta = (page: Page) => page.getByRole("button", { name: "Continue to payment" });

async function signInTo(page: Page, request: APIRequestContext, path: string, email: string) {
  await seedUser(request, { email, onboarded: true });
  await signInWithEmailCode(page, request, email, path);
  await expect(page.getByRole("heading", { level: 1, name: "Review your booking" })).toBeVisible();
}

async function mockBookings(request: APIRequestContext) {
  return (await (await request.get(`${MOCK}/__mock/bookings`)).json()) as {
    id: string;
    status: string;
    expiresAt: string;
    args: Record<string, unknown> & { amounts: Record<string, number> };
  }[];
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("delivery address suggestions fill street and ZIP; typing still works when Google is down", async ({ page, request }) => {
  await signInTo(page, request, DELIVERY_URL, "delivery@example.com");
  const street = page.getByRole("combobox", { name: "Street address" });
  await street.fill("4812 Dodge");
  await expect(page.getByText("Powered by Google")).toBeVisible();
  await expectNoA11yViolations(page);
  await street.press("ArrowDown");
  await street.press("Enter");
  await expect(street).toHaveValue("4812 Dodge St");
  await expect(page.getByLabel("ZIP code")).toHaveValue("68132");
  await expect(page.getByText("Inside the delivery area")).toBeVisible();
  await expect(page.getByText("Powered by Google")).toBeHidden();

  // Google outage: no suggestions, the typed address and ZIP are still accepted.
  await request.post(`${MOCK}/__mock/google`, { data: { mode: "fail" } });
  await street.fill("9 Elm Street");
  await page.getByLabel("ZIP code").fill("68132");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(page.getByText("Inside the delivery area")).toBeVisible();
});

test("pickup: server quote, protection off by default, hold shown separately", async ({
  page,
  request,
}) => {
  await signInTo(page, request, PICKUP_URL, "pickup@example.com");
  await expect(page.getByTestId("review-dates")).toHaveText("Mar 10 – Mar 11 · 1 unit");
  await expect(page.getByRole("link", { name: /Change/ })).toHaveAttribute(
    "href",
    `/listings/${DRILL}`,
  );
  await expect(page.getByRole("radio", { name: /Pickup/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Delivery/ })).toBeDisabled();
  await expect(page.getByText("Delivery address")).toHaveCount(0);
  await expect(page.getByText("Setup & installation")).toHaveCount(0);

  // 1500 + 150 fee + 116 tax (7% of 1650)
  await expect(total(page)).toHaveText("$17.66");
  await expect(page.getByText("Refundable hold $15.00 · not charged today")).toBeVisible();
  const protection = page.getByRole("switch", { name: "Damage protection" });
  await expect(protection).not.toBeChecked();
  await expect(page.getByText("+$1.50")).toBeVisible();
  await expectNoA11yViolations(page);

  await protection.click();
  // + 150 protection (10% of the rental, not taxed)
  await expect(total(page)).toHaveText("$19.16");
  await expect(cta(page)).toBeEnabled();
  await cta(page).click();
  await expect(page.getByRole("heading", { name: "Mock Stripe Checkout" })).toBeVisible();
  const [row] = await mockBookings(request);
  expect(row?.args).toMatchObject({ handoff: "pickup", protection: true, delivery_type: null });
  expect(row?.args.amounts).toMatchObject({
    protectionCents: 150,
    totalCents: 1916,
    holdCents: 1500,
  });
});

test("delivery: types, address radius, windows, installation, then checkout", async ({
  page,
  request,
}) => {
  await signInTo(page, request, DELIVERY_URL, "delivery@example.com");
  await expect(page.getByRole("radio", { name: /Delivery/ })).toBeChecked();
  const bothWays = page.getByRole("radio", { name: /^Both ways/ });
  await expect(bothWays).toBeChecked();
  // 2 trips × $15 − 10% round-trip discount
  await expect(bothWays).toContainText("+$27.00");
  await expect(page.getByRole("radio", { name: /^Drop-off only/ })).toContainText("+$15.00");
  // 9000 + 900 fee + 693 tax + 2700 delivery
  await expect(total(page)).toHaveText("$132.93");
  await expect(cta(page)).toBeDisabled();

  await page.getByLabel("Street address").fill("4812 Dodge St");
  await page.getByLabel("ZIP code").fill("68512");
  await expect(page.getByLabel("ZIP code")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("ZIP code")).toHaveAccessibleDescription(
    /outside the owner's delivery area/,
  );
  await page.getByLabel("ZIP code").fill("68132");
  await expect(page.getByText("Inside the delivery area")).toBeVisible();

  const dropOff = page.getByRole("radiogroup", { name: /Drop-off window · Mar 10/ });
  const pickupBack = page.getByRole("radiogroup", { name: /Return pickup window · Mar 11/ });
  await expect(dropOff.getByRole("radio", { name: /9am–12pm/ })).toBeDisabled();
  await expect(dropOff.getByRole("radio", { name: /9am–12pm/ })).toContainText("Full");
  await dropOff.getByRole("radio", { name: /12pm–3pm/ }).click();
  await expect(pickupBack.getByRole("radio", { name: /12pm–3pm/ })).toBeDisabled();
  await pickupBack.getByRole("radio", { name: /3pm–6pm/ }).click();

  await expect(page.getByText("Provided by the owner")).toBeVisible();
  await page.getByRole("switch", { name: "Setup & installation" }).click();
  await expect(total(page)).toHaveText("$142.93"); // + $10 installation (not taxed)
  await expectNoA11yViolations(page);

  // Return pickup only: no drop-off window, installation unavailable.
  await page.getByRole("radio", { name: /^Return pickup only/ }).click();
  await expect(page.getByRole("switch", { name: "Setup & installation" })).toBeDisabled();
  await expect(dropOff).toHaveCount(0);
  await expect(total(page)).toHaveText("$120.93"); // 10593 + 1500
  await bothWays.click();
  await dropOff.getByRole("radio", { name: /12pm–3pm/ }).click();
  await page.getByRole("switch", { name: "Setup & installation" }).click();
  await expect(total(page)).toHaveText("$142.93");

  await expect(cta(page)).toBeEnabled();
  await cta(page).click();
  await expect(page.getByTestId("stripe-amount")).toHaveText("Pay $142.93");
  const [row] = await mockBookings(request);
  expect(row?.args).toMatchObject({
    handoff: "delivery",
    delivery_type: "both_ways",
    installation: true,
    delivery_postal_code: "68132",
    delivery_street: "4812 Dodge St",
  });
  expect(row?.args.amounts).toMatchObject({
    deliveryCents: 2700,
    installationCents: 1000,
    totalCents: 14293,
  });
});

test("owners see their own listing blocked", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/own`, { data: { listingId: DRILL } });
  await seedUser(request, { email: "owner@example.com", onboarded: true });
  await signInWithEmailCode(page, request, "owner@example.com", PICKUP_URL);
  await expect(page.getByRole("heading", { name: "This is your listing" })).toBeVisible();
  await expect(cta(page)).toHaveCount(0);
});

test("missing dates send you back to the listing", async ({ page, request }) => {
  await seedUser(request, { email: "nodates@example.com", onboarded: true });
  await signInWithEmailCode(page, request, "nodates@example.com", `/book/${DRILL}/review`);
  await expect(page.getByRole("heading", { name: "Pick your dates first" })).toBeVisible();
});

// ---- Phase 4b: Stripe Checkout (mocked by e2e/mock-supabase/server.mjs) ----
type MockSession = {
  id: string;
  bookingId: string;
  amountTotal: number;
  status: string;
  setupFutureUsage: string;
  transferGroup: string;
  expiresAt: number;
};
async function stripeState(request: APIRequestContext) {
  return (await (await request.get(`${MOCK}/__mock/stripe/state`)).json()) as {
    sessions: MockSession[];
    refunds: { payment_intent: string }[];
    deliveries: { status: number; body: { outcome: string } }[];
  };
}

async function toCheckout(page: Page, request: APIRequestContext, email: string) {
  await signInTo(page, request, PICKUP_URL, email);
  await expect(total(page)).toHaveText("$17.66");
  await cta(page).click();
  await expect(page.getByTestId("stripe-amount")).toHaveText("Pay $17.66");
}

test("pay: session priced from the snapshot; the webhook confirms the booking", async ({
  page,
  request,
}) => {
  await toCheckout(page, request, "payer@example.com");
  const [booking] = await mockBookings(request);
  const { sessions } = await stripeState(request);
  expect(sessions).toHaveLength(1);
  const [s] = sessions;
  expect(s).toMatchObject({
    bookingId: booking!.id,
    amountTotal: booking!.args.amounts.totalCents,
    status: "open",
    setupFutureUsage: "off_session",
    transferGroup: `booking_${booking!.id}`,
  });
  // Session (≈30 min) ends before the 35-minute hold.
  const holdEnds = Date.parse(booking!.expiresAt);
  expect(s!.expiresAt * 1000).toBeLessThan(holdEnds);
  expect(s!.expiresAt * 1000 - Date.now()).toBeGreaterThanOrEqual(30 * 60_000);

  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page).toHaveURL(/\/bookings\/[0-9a-f-]+\/success\?session_id=cs_test_mock_/);
  await expect(page.getByRole("heading", { name: "Booking confirmed" })).toBeVisible();
  await expect(page.getByTestId("booking-summary")).toContainText("Cordless drill");
  expect((await stripeState(request)).deliveries).toEqual([
    { status: 200, body: { received: true, outcome: "confirmed" } },
  ]);
  await expectNoA11yViolations(page);
});

test("the success redirect alone never confirms; the page waits for the webhook", async ({
  page,
  request,
}) => {
  await request.post(`${MOCK}/__mock/stripe/defer`, { data: { on: true } });
  await toCheckout(page, request, "waiter@example.com");
  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page.getByRole("heading", { name: "Confirming your payment…" })).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(page.getByRole("heading", { name: "Booking confirmed" })).toHaveCount(0);
  await expectNoA11yViolations(page);
  await request.post(`${MOCK}/__mock/stripe/deliver`);
  await expect(page.getByRole("heading", { name: "Booking confirmed" })).toBeVisible();
});

test("cancel: return to the same session, or change the booking while the hold lasts", async ({
  page,
  request,
}) => {
  await toCheckout(page, request, "changer@example.com");
  await page.getByRole("link", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: "Payment not finished" })).toBeVisible();
  await expect(page.getByTestId("hold-until")).toContainText("holding your dates until");
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "Return to payment" }).click();
  await expect(page.getByTestId("stripe-amount")).toHaveText("Pay $17.66");
  expect((await stripeState(request)).sessions).toHaveLength(1); // reused

  await page.getByRole("link", { name: "Back" }).click();
  await page.getByRole("button", { name: "Change booking" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Review your booking" })).toBeVisible();
  const [booking] = await mockBookings(request);
  expect(booking!.status).toBe("cancelled");
  expect((await stripeState(request)).sessions[0]!.status).toBe("expired");
});

test("late payment after the hold ended is refunded automatically", async ({ page, request }) => {
  await toCheckout(page, request, "late@example.com");
  await request.post(`${MOCK}/__mock/stripe/expire-hold`);
  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page.getByRole("heading", { name: "Your hold ended" })).toBeVisible();
  await expect(page.getByText("Your payment is being refunded")).toBeVisible();
  const state = await stripeState(request);
  expect(state.deliveries[0]?.body.outcome).toBe("refund_required");
  expect(state.refunds).toHaveLength(1);
});
