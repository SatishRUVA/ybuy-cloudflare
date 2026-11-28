/** Phase 9d: where a renter with an unpaid balance settles it (shared by routes and UI). */
export const PAY_NOW_URL = "/payments/due";
export const UNPAID_BALANCE_MESSAGE = "You have an unpaid balance. Pay it to book, bid or pay for an auction.";

/** The extra field routes add to an `unpaid_balance` answer. */
export const payNowExtra = (code: string) => (code === "unpaid_balance" ? { payNowUrl: PAY_NOW_URL } : {});
