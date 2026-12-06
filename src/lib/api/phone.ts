import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { verificationPhone } from "@/lib/validation/phone";

export class PhoneError extends Error {}

function phoneError(error: { code?: string; message?: string }): PhoneError {
  if (error.code === "phone_exists" || error.message?.includes("This number is already on another account")) {
    return new PhoneError("This number is already on another account");
  }
  if (error.code === "otp_expired") return new PhoneError("That code is invalid or expired. Check your latest SMS or resend.");
  if (error.code?.includes("rate_limit")) return new PhoneError("Too many requests. Wait a minute and try again.");
  return new PhoneError("Phone verification failed. Please try again.");
}

async function client() {
  const db = await loadSupabaseBrowserClient();
  if (!db) throw new PhoneError("Phone verification is unavailable. Please try again later.");
  return db;
}

export async function requestPhoneCode(value: string): Promise<string> {
  const phone = verificationPhone(value);
  if (!phone) throw new PhoneError("Enter a valid US phone number.");
  const { error } = await (await client()).auth.updateUser({ phone });
  if (error) throw phoneError(error);
  return phone;
}

export async function verifyPhoneCode(phone: string, token: string): Promise<void> {
  if (!verificationPhone(phone) || !/^\d{6}$/.test(token)) throw new PhoneError("Enter the 6-digit code from your SMS.");
  const { data, error } = await (await client()).auth.verifyOtp({ phone, token, type: "phone_change" });
  if (error) throw phoneError(error);
  if (!data.user?.phone_confirmed_at) throw new PhoneError("Your phone was not confirmed. Request another code.");
}
