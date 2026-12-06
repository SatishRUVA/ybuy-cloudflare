import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { verificationPhone } from "@/lib/validation/phone";
import { verifyMfa } from "./mfa";

export class PhoneError extends Error {}

export class PhoneMfaRequiredError extends PhoneError {
  constructor(readonly factorId: string) {
    super("Confirm your authenticator before changing your phone.");
  }
}

function phoneError(error: { code?: string; message?: string }): PhoneError {
  if (error.code === "phone_exists" || error.message?.includes("This number is already on another account")) {
    return new PhoneError("This number is already on another account.");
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

async function refusePhone(db: SupabaseClient, error: { code?: string; message?: string }): Promise<never> {
  if (error.code === "insufficient_aal") {
    const { data, error: factorError } = await db.auth.mfa.listFactors();
    if (factorError) throw new PhoneError("Could not load your authenticator. Please try again.");
    const factor = data?.totp.find((item) => item.status === "verified");
    if (!factor) throw new PhoneError("Sign in with your enabled second factor before changing your phone.");
    throw new PhoneMfaRequiredError(factor.id);
  }
  throw phoneError(error);
}

export async function requestPhoneCode(value: string): Promise<string> {
  const phone = verificationPhone(value);
  if (!phone) throw new PhoneError("Enter a valid US phone number.");
  const db = await client();
  const { error } = await db.auth.updateUser({ phone });
  if (error) await refusePhone(db, error);
  return phone;
}

export async function verifyPhoneCode(phone: string, token: string): Promise<void> {
  if (!verificationPhone(phone) || !/^\d{6}$/.test(token)) throw new PhoneError("Enter the 6-digit code from your SMS.");
  const db = await client();
  const { data, error } = await db.auth.verifyOtp({ phone, token, type: "phone_change" });
  if (error) await refusePhone(db, error);
  if (!data.user?.phone_confirmed_at) throw new PhoneError("Your phone was not confirmed. Request another code.");
}

export async function verifyPhoneMfa(factorId: string, code: string): Promise<void> {
  if (!/^\d{6}$/.test(code)) throw new PhoneError("Enter the 6-digit code from your authenticator.");
  await verifyMfa(await client(), factorId, code);
}
