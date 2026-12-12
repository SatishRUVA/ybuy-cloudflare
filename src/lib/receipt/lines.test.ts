import { bookingLines, extensionLines, totalPaidLine } from "./lines";
import { ReceiptSchema } from "./schema";

it("builds the stored booking lines without recalculating the total", () => {
  expect(bookingLines({
    rentalCents: 5000, discountCents: 500, serviceFeeCents: 400, deliveryCents: 200,
    installationCents: 0, protectionCents: 100, taxCents: 300, totalCents: 5500,
  })).toEqual([
    { label: "Rental", cents: 5000 }, { label: "Multi-day discount", cents: -500 },
    { label: "Service fee", cents: 400 }, { label: "Delivery", cents: 200 },
    { label: "Damage protection", cents: 100 }, { label: "Tax", cents: 300 },
  ]);
});

it("keeps waived extension components separate from the booking", () => {
  expect(extensionLines({
    id: "00000000-0000-4000-8000-000000000001", originalEndDate: "2027-01-01",
    newEndDate: "2027-01-02", rentalCents: 25, serviceFeeCents: 5, totalCents: 30,
    chargeClass: "waived",
  })).toEqual([{ label: "Rental", cents: 25 }, { label: "Service fee", cents: 5 }]);
});

it("uses the database total paid rather than recalculating it from displayed amounts", () => {
  const receipt = ReceiptSchema.parse({
    id: "00000000-0000-4000-8000-000000000001", publicCode: null, item: "Table", ownerName: "Owner",
    startDate: "2027-01-01", endDate: "2027-01-02", paidAt: null, cardLast4: null, cardBrand: null,
    breakdown: { rentalCents: 5000, discountCents: 0, serviceFeeCents: 0, deliveryCents: 0,
      installationCents: 0, protectionCents: 0, taxCents: 0, totalCents: 5000 },
    holdCents: 10000, holdCaptured: true, extensions: [], unconfirmedExtensionPayments: [],
    charges: [{ id: "00000000-0000-4000-8000-000000000002", kind: "late_fee",
      amountCents: 1500, fromHoldCents: 1000, cardCents: 500 }],
    refunds: [{ id: "00000000-0000-4000-8000-000000000003", amountCents: 200,
      status: "created", kind: "booking", unconfirmedExtension: false }],
    balancePayments: [], totalPaidCents: 6300,
  });
  expect(totalPaidLine(receipt)).toEqual({ label: "Total paid", cents: 6300 });
});
