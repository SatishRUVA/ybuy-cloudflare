"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AsYouType } from "libphonenumber-js";
import { REGEXP_ONLY_DIGITS } from "input-otp";
import { Phone } from "lucide-react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { SuccessCheck } from "@/components/ui/success-check";
import { PhoneMfaRequiredError, requestPhoneCode, verifyPhoneCode, verifyPhoneMfa } from "@/lib/api/phone";
import { getSignupRewardStatus, type SignupRewardStatus } from "@/lib/api/rewards";
import type { AppConfig } from "@/lib/api/schemas/config";
import { isDevTestOtpTarget } from "@/lib/auth/sms-config";
import { queryKeys } from "@/lib/queries/keys";
import { verificationPhone } from "@/lib/validation/phone";
import { RewardCelebration } from "./reward-celebration";

function formatPhone(value: string) {
  if (!/^\+?[0-9().\s-]*$/.test(value) || (value.startsWith("+") && !value.startsWith("+1"))) return value;
  let digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return new AsYouType("US").input(digits);
}

function maskedPhone(value: string) {
  const digits = value.replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ***-${digits.slice(6)}` : "";
}

export function PhoneVerification({
  rewards, verified = false, verifiedPhone, onDone, onSkip,
}: {
  rewards: AppConfig["rewards"];
  verified?: boolean;
  verifiedPhone?: string | null;
  onDone?: () => void;
  onSkip?: () => void;
}) {
  const queryClient = useQueryClient();
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [confirmedPhone, setConfirmedPhone] = useState(verifiedPhone ?? "");
  const [code, setCode] = useState("");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [authenticatorCode, setAuthenticatorCode] = useState("");
  const [attempts, setAttempts] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const deadline = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(verified);
  const [receipt, setReceipt] = useState<SignupRewardStatus | null>(null);
  const [celebrate, setCelebrate] = useState(false);
  const baseline = useRef<SignupRewardStatus | null>(null);
  const verifiedInThisFlow = useRef(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const phoneId = useId();
  const credit = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 })
    .format(Math.round(rewards.signupPoints * rewards.valueOf100PointsCents / 100) / 100)
    .replace(/\.00$/, "");

  useEffect(() => {
    if (!sentTo) return;
    codeRef.current?.focus();
    const timer = window.setInterval(() => setRemaining(Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))), 250);
    return () => window.clearInterval(timer);
  }, [sentTo]);

  useEffect(() => {
    if (factorId) codeRef.current?.focus();
  }, [factorId]);

  useEffect(() => {
    if (sentTo && !factorId && !busy) codeRef.current?.focus();
  }, [sentTo, factorId, busy]);

  useEffect(() => {
    if (!verified || !done || verifiedInThisFlow.current) return;
    let active = true;
    void getSignupRewardStatus().then((value) => {
      if (!active) return;
      baseline.current = value;
      setReceipt(value);
    }).catch(() => {
      if (active) setError("Could not load signup rewards. Try again.");
    });
    return () => { active = false; };
  }, [verified, done]);

  async function refreshReward() {
    setBusy(true);
    setError(null);
    try {
      if (baseline.current) await queryClient.cancelQueries({ queryKey: queryKeys.signupReward(baseline.current.userId) });
      const value = await getSignupRewardStatus();
      if (baseline.current && value.userId !== baseline.current.userId) {
        throw new Error("Your account changed. Refresh this page to view your points.");
      }
      queryClient.setQueryData(queryKeys.signupReward(value.userId), value);
      setReceipt(value);
      setCelebrate(verifiedInThisFlow.current && value.status === "granted" && value.grant !== null
        && baseline.current !== null && value.grant.id !== baseline.current.grant?.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load signup rewards. Try again.");
    } finally { setBusy(false); }
  }

  async function send() {
    const canonicalPhone = sentTo ?? verificationPhone(phone);
    if (!canonicalPhone) {
      setPhoneError("Enter a valid US phone number.");
      return;
    }
    setPhoneError(null);
    setBusy(true);
    setError(null);
    try {
      if (!baseline.current) baseline.current = await getSignupRewardStatus();
      const canonical = await requestPhoneCode(canonicalPhone);
      deadline.current = Date.now() + 60_000;
      setRemaining(60);
      setSentTo(canonical);
      setCode("");
      setAttempts(0);
      codeRef.current?.focus();
    } catch (cause) {
      if (cause instanceof PhoneMfaRequiredError) setFactorId(cause.factorId);
      setError(cause instanceof Error ? cause.message : "Could not send the SMS. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(value = code) {
    if (!sentTo || attempts >= 3 || busy || !/^\d{6}$/.test(value)) return;
    setBusy(true);
    setError(null);
    try {
      await verifyPhoneCode(sentTo, value);
    } catch (cause) {
      if (cause instanceof PhoneMfaRequiredError) setFactorId(cause.factorId);
      else {
        setAttempts((n) => n + 1);
        setCode("");
      }
      setError(cause instanceof Error ? cause.message : "Could not verify the code. Try again.");
      setBusy(false);
      return;
    }
    verifiedInThisFlow.current = true;
    setConfirmedPhone(sentTo);
    setDone(true);
    setSentTo(null);
    setCode("");
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.authUser }),
        queryClient.invalidateQueries({ queryKey: queryKeys.myProfile }),
        refreshReward(),
      ]);
    } catch {
      setError("Phone verified, but account details could not be refreshed. Try again.");
    } finally { setBusy(false); }
  }

  async function verifyAuthenticator() {
    if (!factorId) return;
    setBusy(true);
    setError(null);
    try {
      await verifyPhoneMfa(factorId, authenticatorCode);
      setFactorId(null);
      setAuthenticatorCode("");
      if (sentTo) await verify();
      else await send();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify your authenticator. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5" aria-labelledby="phone-title">
      <div className="flex flex-wrap items-start gap-3">
        <span className={done ? "grid size-10 shrink-0 place-items-center rounded-lg bg-success-container text-success-foreground" : "grid size-10 shrink-0 place-items-center rounded-lg bg-selected text-selected-foreground"}>
          {done ? <SuccessCheck className="size-5" /> : <Phone aria-hidden="true" className="size-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="phone-title" className="text-title-lg">{done ? "Phone verified" : sentTo && !factorId ? "Enter the 6-digit code" : "Add your phone"}</h2>
          {done && confirmedPhone ? <p className="text-body-md text-muted-foreground">{maskedPhone(confirmedPhone)}</p> : null}
        </div>
        {!done && !sentTo && rewards.enabled ? <span className="rounded-full bg-warning-container px-3 py-1 text-label-md text-warning-foreground">+{rewards.signupPoints} points</span> : null}
        {done && receipt?.grant && (receipt.status === "granted" || receipt.status === "already_granted") ? <span className="text-label-md text-success-foreground">+{receipt.grant.points} pts added</span> : null}
        {done && !celebrate ? <Button variant="link" disabled={busy} onClick={() => {
          setDone(false); setSentTo(null); setError(null); setReceipt(null);
          baseline.current = null; verifiedInThisFlow.current = false;
        }}>Change</Button> : null}
      </div>
      {!done && !sentTo && !factorId ? <p className="text-body-md text-muted-foreground">
        So Support can call you back about a booking. You can always reach us by message.
      </p> : null}
      {error ? <Banner tone="error" title={error} /> : null}
      {done ? (
        <>
          {celebrate && receipt?.grant ? (
            <RewardCelebration grant={receipt.grant} onContinue={() => { setCelebrate(false); onDone?.(); }} />
          ) : (
            <>
              {!receipt && !error ? <p className="text-body-md">Checking signup reward...</p> : null}
              {receipt?.status === "already_claimed" ? <p className="text-body-md">Phone verified. This number already earned the signup bonus.</p> : null}
              {receipt?.status === "pending" ? <p className="text-body-md">Phone verified. Your signup bonus is awaiting confirmation.</p> : null}
              {receipt?.status === "granted" || receipt?.status === "already_granted" ? <p className="text-body-md">Your signup bonus was already added.</p> : null}
              {onDone && receipt ? <Button disabled={busy} onClick={onDone}>Continue</Button> : null}
            </>
          )}
          {error ? <Button variant="secondary" disabled={busy} onClick={() => void refreshReward()}>Retry reward status</Button> : null}
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void (factorId ? verifyAuthenticator() : sentTo ? verify() : send()); }}>
          {factorId ? (
            <>
              <p className="text-body-md">Your account uses two-step verification. Use the current code from your authenticator app, not the SMS test code.</p>
              <FormField label="Authenticator code" required>
                {(p) => <Input {...p} ref={codeRef} value={authenticatorCode} onChange={(e) => { setAuthenticatorCode(e.target.value); setError(null); }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} />}
              </FormField>
              <Button type="submit" loading={busy} disabled={busy || !/^\d{6}$/.test(authenticatorCode)}>Verify authenticator</Button>
              <Button type="button" variant="link" disabled={busy} onClick={() => { setFactorId(null); setAuthenticatorCode(""); setError(null); }}>Back to phone</Button>
            </>
          ) : sentTo ? (
            <>
              <p className="text-body-md text-muted-foreground">
                Sent to {new AsYouType("US").input(sentTo).replace(/^\+1 /, "")} {"\u00b7"}{" "}
                <Button type="button" variant="link" disabled={busy} onClick={() => { setSentTo(null); setCode(""); setError(null); }}>Change number</Button>
              </p>
              <InputOTP ref={codeRef} aria-label="6-digit SMS code" maxLength={6} pattern={REGEXP_ONLY_DIGITS} inputMode="numeric" autoComplete="one-time-code" value={code} disabled={busy || attempts >= 3}
                onChange={(value) => { setCode(value); setError(null); }}
                onComplete={(value) => { if (!busy && attempts < 3) void verify(value); }}>
                <InputOTPGroup>{[0, 1, 2].map((index) => <InputOTPSlot key={index} index={index} />)}</InputOTPGroup>
                <InputOTPGroup>{[3, 4, 5].map((index) => <InputOTPSlot key={index} index={index} />)}</InputOTPGroup>
              </InputOTP>
              {attempts >= 3 ? <p role="alert">Three attempts used. Resend for a new code.</p> : null}
              <Button type="button" variant="secondary" disabled={busy || remaining > 0} onClick={() => void send()}>
                {remaining > 0 ? `Resend in ${remaining}s` : "Resend code"}
              </Button>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={phoneId} className="text-label-md">Phone number</label>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <Input id={phoneId} ref={phoneRef} type="tel" inputMode="tel" autoComplete="tel-national" aria-required="true" aria-invalid={phoneError ? true : undefined} aria-describedby={`${phoneId}-hint${phoneError ? ` ${phoneId}-error` : ""}`} leadingIcon={<span className="text-label-md">+1</span>} value={phone}
                    onChange={(e) => { setPhone(formatPhone(e.target.value)); setError(null); }}
                    onBlur={() => setPhoneError(verificationPhone(phone) ? null : "Enter a valid US phone number.")} />
                  <Button type="submit" loading={busy} disabled={busy}>Send code</Button>
                </div>
                <p id={`${phoneId}-hint`} className="text-body-sm text-muted-foreground">US numbers only. Your number is never shown to other people.</p>
                {phoneError ? <p id={`${phoneId}-error`} className="text-body-sm text-destructive-foreground">{phoneError}</p> : null}
              </div>
            </>
          )}
        </form>
      )}
      {!done && onSkip ? (
        <Dialog>
          <DialogTrigger asChild><Button variant="link" disabled={busy}>Skip for now</Button></DialogTrigger>
          <DialogContent title="Skip for now?" description={`You'll miss ${rewards.signupPoints} points (${credit}), and support is limited to messages (no call-backs).`} footer={
            <>
              <DialogClose asChild><Button variant="secondary" onClick={() => window.setTimeout(() => (sentTo ? codeRef : phoneRef).current?.focus(), 0)}>Add phone</Button></DialogClose>
              <Button onClick={onSkip}>Skip anyway</Button>
            </>
          } />
        </Dialog>
      ) : null}
      {!done && isDevTestOtpTarget() && !factorId ? (
        <p className="rounded-lg border border-dashed border-violet-500 bg-violet-50 p-3 text-body-sm text-violet-900">
          <strong>Dev only:</strong> Test mode: use 555-555-0100, code 000000. Each test number earns the bonus once. Use 555-555-0101, 0102{"\u2026"} for more accounts.
        </p>
      ) : null}
    </section>
  );
}
