import Link from "next/link";
import { PAY_NOW_URL } from "@/lib/payments/pay-now";

/** Shown with the server's `unpaid_balance` refusal (booking review, bid form, auction pay). */
export function PayNowLink() {
  return (
    <Link
      href={PAY_NOW_URL}
      data-testid="pay-now-link"
      className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
    >
      Pay your balance
    </Link>
  );
}
