import { containsPhoneNumber, redactPhoneNumbers } from "./redact";

it.each([
  ["call +1 (555) 123-4567 now", "call [phone hidden] now"],
  ["call (555) 123-4567", "call [phone hidden]"],
  ["555 123 4567", "[phone hidden]"],
  ["5551234567", "[phone hidden]"],
  ["1-555-123-4567", "[phone hidden]"],
  ["+1 555.123.4567 or 555-123-4568", "[phone hidden] or [phone hidden]"],
])("hides %s", (input, out) => {
  expect(redactPhoneNumbers(input)).toBe(out);
  expect(containsPhoneNumber(input)).toBe(true);
});

it.each([
  "See you at 9, 2 units",
  "Total is $120.50",
  "Door code 1234",
  "Pickup on 2026-12-05 at 9",
  "From 2026-12-05 to 2026-12-07",
  "Deposit is $1,000,000",
  "Booking 60000000",
  "Reference 60000000-0000-4000-8000-000000000001",
  "Call 555 1234",
])("keeps %s", (input) => {
  expect(containsPhoneNumber(input)).toBe(false);
  expect(redactPhoneNumbers(input)).toBe(input);
});
