import { expect, test } from "@playwright/test";
import { MOCK, resetMock, seedUser, signInWithEmailCode } from "./helpers";

const BOOKING = "80000000-0000-4000-8000-000000000001";
const OTHER = "80000000-0000-4000-8000-000000000002";
const receipt = {
  id: BOOKING, publicCode: "YB-1234", item: "Folding tables", ownerName: "Olivia",
  startDate: "2027-03-10", endDate: "2027-03-13", paidAt: "2027-03-01T12:00:00Z",
  cardLast4: "1234", cardBrand: "visa", holdCents: 15000, holdCaptured: false,
  breakdown: { rentalCents: 5000, discountCents: 500, serviceFeeCents: 500, deliveryCents: 0,
    installationCents: 0, protectionCents: 0, taxCents: 390, totalCents: 5390 },
  extensions: [{ id: OTHER, originalEndDate: "2027-03-12", newEndDate: "2027-03-13",
    rentalCents: 25, serviceFeeCents: 5, totalCents: 30, chargeClass: "waived" }],
  unconfirmedExtensionPayments: [{ id: "80000000-0000-4000-8000-000000000006",
    refundId: "80000000-0000-4000-8000-000000000007", amountCents: 800 }],
  charges: [{ id: "80000000-0000-4000-8000-000000000008", kind: "late_fee",
    amountCents: 1500, fromHoldCents: 1000, cardCents: 500 }],
  refunds: [{ id: "80000000-0000-4000-8000-000000000003", amountCents: 200, status: "created",
    kind: "booking", unconfirmedExtension: false },
    { id: "80000000-0000-4000-8000-000000000004", amountCents: 100, status: "pending",
      kind: "charge", unconfirmedExtension: false },
    { id: "80000000-0000-4000-8000-000000000007", amountCents: 800, status: "created",
      kind: "extension", unconfirmedExtension: true }],
  balancePayments: [{ id: "80000000-0000-4000-8000-000000000005", amountCents: 300, createdAt: "2027-03-02T00:00:00Z" }],
  totalPaidCents: 6990,
};

test("account sections open and return to the menu on phones", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await resetMock(request);
  await seedUser(request, { email: "renter@example.com", onboarded: true });
  await signInWithEmailCode(page, request, "renter@example.com", "/account");
  await expect(page.getByRole("heading", { name: "Profile" })).toBeHidden();
  await page.getByRole("link", { name: "Verification" }).click();
  await expect(page.getByRole("heading", { name: "Verification" })).toBeVisible();
  await page.getByRole("link", { name: "‹ Account" }).click();
  await expect(page.getByRole("link", { name: "Receipts" })).toBeVisible();
});

test("shows the receipt and prints only its content", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await resetMock(request);
  const { id } = await seedUser(request, { email: "renter@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/receipt`, { data: { userId: id, receipts: { [BOOKING]: receipt } } });
  await signInWithEmailCode(page, request, "renter@example.com", `/bookings/${BOOKING}/receipt`);
  await expect(page.getByRole("heading", { name: "Receipt", exact: true })).toBeVisible();
  await expect(page.getByText("Visa ending 1234")).toBeVisible();
  await expect(page.getByText("No charge")).toBeVisible();
  await expect(page.getByText("Charge refund of $1.00 on the way")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Charges after the rental" })).toBeVisible();
  await expect(page.getByText("From your hold")).toBeVisible();
  await expect(page.getByText("Charged to your card")).toBeVisible();
  await expect(page.getByText("Extension payment (not confirmed)")).toBeVisible();
  await expect(page.getByText("Refunded", { exact: true })).toBeVisible();
  await expect(page.getByText("Total paid")).toBeVisible();
  await expect(page.getByText("$69.90")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  await expect(page.getByText("-$2.00")).toHaveCount(1);
  await expect(page.getByText("$3.00", { exact: true })).toBeVisible();
  await page.evaluate(() => { window.print = () => { document.body.dataset.printCalled = "yes"; }; });
  await page.getByRole("button", { name: "Print or save as PDF" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-print-called", "yes");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("[data-site-header]")).toBeHidden();
  await expect(page.locator("[data-site-footer]")).toBeHidden();
  await expect(page.getByRole("button", { name: "Print or save as PDF", includeHidden: true })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Receipt", exact: true })).toBeVisible();
});

test("lists paid receipts and shows payout tax-form links on a 375px account page", async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await resetMock(request);
  const { id } = await seedUser(request, { email: "renter@example.com", onboarded: true });
  const paidReceipts = Array.from({ length: 21 }, (_, index) => {
    const number = 21 - index;
    const receiptId = `80000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
    return {
      id: receiptId,
      publicCode: `YB-${String(number).padStart(4, "0")}`,
      item: `Paid booking ${number}`,
      startDate: "2027-03-10",
      endDate: "2027-03-13",
      paidAt: `2027-03-${String(number).padStart(2, "0")}T12:00:00Z`,
    };
  });
  await request.post(`${MOCK}/__mock/account`, {
    data: {
      userId: id,
      paidReceipts,
      payoutAccount: {
        accountId: "acct_test",
        detailsSubmitted: true,
        payoutsEnabled: true,
        chargesEnabled: false,
        requirementsDue: ["external_account"],
      },
    },
  });

  await signInWithEmailCode(page, request, "renter@example.com", "/account");
  await page.getByRole("link", { name: "Receipts" }).click();
  await expect(page.getByRole("heading", { name: "Receipts" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Paid booking 21/ })).toHaveAttribute(
    "href",
    `/bookings/${paidReceipts[0]?.id}/receipt`,
  );
  await expect(page.locator('a[href$="/receipt"]')).toHaveCount(20);
  const receiptLink = page.getByRole("link", { name: /Paid booking 21/ });
  expect((await receiptLink.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole("link", { name: "Next" }).click();
  await expect(page).toHaveURL(/\/account\?section=receipts&receiptsPage=2$/);
  await expect(page.getByRole("link", { name: /Paid booking 1/ })).toBeVisible();
  await expect(page.locator('a[href$="/receipt"]')).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Previous" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("link", { name: "‹ Account" }).click();
  await page.getByRole("link", { name: "Tax forms" }).click();
  await expect(page.getByRole("heading", { name: "Tax forms" })).toBeVisible();
  await expect(page.getByText("Tax forms for your earnings are issued by Stripe.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Stripe dashboard" })).toBeVisible();
  await expect(page.getByText("Stripe needs more information")).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue payout setup" })).toHaveAttribute("href", "/owner/become");
});
