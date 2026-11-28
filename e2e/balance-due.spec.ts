import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Renter balances (Phase 9d) against the mock Supabase. The mock blocks create_booking while a
// seeded balance is open; the real block, amounts and offset rules are covered by
// supabase/tests/renter-balances.

const DRILL = "5eed0000-0000-4000-8000-000000000001";
const REVIEW = `/book/${DRILL}/review?${new URLSearchParams({ start: "2027-03-10", end: "2027-03-11", qty: "1", handoff: "pickup" })}`;
const BALANCE = "80000000-0000-4000-8000-000000000001";

async function seedBalance(request: APIRequestContext, userId: string, canOffset: boolean) {
  await request.post(`${MOCK}/__mock/balances`, {
    data: {
      userId,
      items: [
        {
          id: BALANCE,
          bookingId: "70000000-0000-4000-8000-000000000009",
          listingTitle: "Party tent",
          kind: "late_fee",
          amountCents: 5000,
          remainingCents: 5000,
          createdAt: "2026-11-20T10:00:00Z",
          canOffset,
        },
      ],
    },
  });
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("blocked booking → Pay now → paid → booking goes through", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: "owes@example.com", onboarded: true });
  await seedBalance(request, id, false);
  await signInWithEmailCode(page, request, "owes@example.com", REVIEW);
  await waitForHeader(page);
  await expect(page.getByTestId("balance-due-badge")).toContainText("$50.00");

  await page.getByRole("button", { name: "Continue to payment" }).click();
  await expect(page.getByText("You have an unpaid balance. Pay it to book, bid or pay for an auction.")).toBeVisible();
  await page.getByTestId("pay-now-link").click();

  await expect(page).toHaveURL(/\/payments\/due$/);
  await expect(page.getByRole("heading", { level: 1, name: "Payments due" })).toBeVisible();
  const item = page.getByTestId("balance-item");
  await expect(item).toContainText("Late fee: Party tent");
  await expect(item).toContainText("$50.00");
  await expect(item.getByRole("button", { name: "Deduct from my payouts" })).toHaveCount(0);
  await expectNoA11yViolations(page);

  await item.getByRole("button", { name: "Pay now" }).click();
  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page).toHaveURL(/\/payments\/due\?paid=1$/);
  await expect(page.getByText("Nothing due")).toBeVisible();

  await page.goto(REVIEW);
  await page.getByRole("button", { name: "Continue to payment" }).click();
  await expect(page).toHaveURL(/__mock\/stripe\/pay\/cs_test_mock_/);
});

test("owner-renters can deduct the balance from their upcoming payouts", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: "earner@example.com", onboarded: true });
  await seedBalance(request, id, true);
  await signInWithEmailCode(page, request, "earner@example.com", "/payments/due");
  await waitForHeader(page);
  const item = page.getByTestId("balance-item");
  await expect(item).toContainText("Your upcoming payouts cover this");
  await item.getByRole("button", { name: "Deduct from my payouts" }).click();
  await expect(page.getByText("Nothing due")).toBeVisible();
  expect((await (await request.get(`${MOCK}/__mock/balances/state`)).json())[0]).toMatchObject({ status: "offset" });
});
