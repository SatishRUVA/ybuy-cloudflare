import { bookingLines, extensionLines } from "./lines";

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
