import { expect, test } from "@playwright/test";
import { MOCK, resetMock, seedUser, signInWithEmailCode } from "./helpers";

const BOOKING = "80000000-0000-4000-8000-000000000001";
const OTHER = "80000000-0000-4000-8000-000000000002";
const receipt = {
  id: BOOKING, publicCode: "YB-1234", item: "Folding tables", ownerName: "Olivia",
  startDate: "2027-03-10", endDate: "2027-03-13", paidAt: "2027-03-01T12:00:00Z",
  cardLast4: "1234", holdCents: 15000, holdCaptured: false,
  breakdown: { rentalCents: 5000, discountCents: 500, serviceFeeCents: 500, deliveryCents: 0,
    installationCents: 0, protectionCents: 0, taxCents: 390, totalCents: 5390 },
  extensions: [{ id: OTHER, originalEndDate: "2027-03-12", newEndDate: "2027-03-13",
    rentalCents: 25, serviceFeeCents: 5, totalCents: 30, chargeClass: "waived" }],
  refunds: [{ id: "80000000-0000-4000-8000-000000000003", amountCents: 200, status: "created" },
    { id: "80000000-0000-4000-8000-000000000004", amountCents: 100, status: "pending" }],
  balancePayments: [{ id: "80000000-0000-4000-8000-000000000005", amountCents: 300, createdAt: "2027-03-02T00:00:00Z" }],
};

test("shows the receipt and prints only its content", async ({ page, request }) => {
  await resetMock(request);
  const { id } = await seedUser(request, { email: "renter@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/receipt`, { data: { userId: id, receipts: { [BOOKING]: receipt } } });
  await signInWithEmailCode(page, request, "renter@example.com", `/bookings/${BOOKING}/receipt`);
  await expect(page.getByRole("heading", { name: "Receipt", exact: true })).toBeVisible();
  await expect(page.getByText("Card ending 1234")).toBeVisible();
  await expect(page.getByText("No charge")).toBeVisible();
  await expect(page.getByText("Refund of $1.00 on the way")).toBeVisible();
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
