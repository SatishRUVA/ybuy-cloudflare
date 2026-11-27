/**
 * Mirror of public.redact_phone_numbers (the server is the authority; send_message applies it).
 * Real phone formats only: 10 digits with an optional +1 / 1, and spaces, dashes, dots or
 * brackets between the groups. Dates, money amounts and booking references don't match. Used
 * only to warn the sender before they send.
 */
export const PHONE_PATTERN = /(?<!\d)(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
export const PHONE_PLACEHOLDER = "[phone hidden]";

export const redactPhoneNumbers = (text: string): string => text.replace(PHONE_PATTERN, PHONE_PLACEHOLDER);
export const containsPhoneNumber = (text: string): boolean => redactPhoneNumbers(text) !== text;
