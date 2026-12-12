import type { Receipt } from "./schema";

export function bookingLines(b: Receipt["breakdown"]) {
  return [
    { label: "Rental", cents: b.rentalCents },
    ...(b.discountCents > 0 ? [{ label: "Multi-day discount", cents: -b.discountCents }] : []),
    { label: "Service fee", cents: b.serviceFeeCents },
    ...(b.deliveryCents > 0 ? [{ label: "Delivery", cents: b.deliveryCents }] : []),
    ...(b.installationCents > 0 ? [{ label: "Installation", cents: b.installationCents }] : []),
    ...(b.protectionCents > 0 ? [{ label: "Damage protection", cents: b.protectionCents }] : []),
    { label: "Tax", cents: b.taxCents },
  ];
}

export function extensionLines(e: Receipt["extensions"][number]) {
  return [
    { label: "Rental", cents: e.rentalCents },
    { label: "Service fee", cents: e.serviceFeeCents },
  ];
}

export function totalPaidLine(receipt: Receipt) {
  return { label: "Total paid", cents: receipt.totalPaidCents };
}

export function refundLabel(kind: Receipt["refunds"][number]["kind"]) {
  switch (kind) {
    case "booking": return "Booking refund";
    case "extension": return "Extension refund";
    case "charge": return "Charge refund";
    case "hold": return "Hold refund";
    case "other": return "Refund";
  }
}
