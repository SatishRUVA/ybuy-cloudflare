import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export function usPhone(value: string): string | null {
  if (!/^[+0-9(). -]+$/.test(value.trim())) return null;
  const phone = parsePhoneNumberFromString(value, "US");
  return phone?.country === "US" && phone.isValid() && !phone.ext && !/^[2-9]11$/.test(phone.nationalNumber.slice(3, 6))
    ? phone.number : null;
}
