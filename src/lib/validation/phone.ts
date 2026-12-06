import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { isDevTestOtpTarget } from "@/lib/auth/sms-config";

export function usPhone(value: string): string | null {
  if (!/^[+0-9(). -]+$/.test(value.trim())) return null;
  const phone = parsePhoneNumberFromString(value, "US");
  return phone?.country === "US" && phone.isValid() && !phone.ext && !/^[2-9]11$/.test(phone.nationalNumber.slice(3, 6))
    ? phone.number : null;
}

export function verificationPhone(value: string): string | null {
  const real = usPhone(value);
  if (real) return real;
  if (!isDevTestOtpTarget() || !/^[+0-9(). -]+$/.test(value.trim())) return null;
  const compact = value.trim().replace(/[(). -]/g, "");
  return /^(?:\+?1)?55555501[0-9]{2}$/.test(compact) ? `+1${compact.slice(-10)}` : null;
}
