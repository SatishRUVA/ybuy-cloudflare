"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { PhoneMfaRequiredError, requestPhoneCode, verifyPhoneCode, verifyPhoneMfa } from "@/lib/api/phone";
import type { AppConfig } from "@/lib/api/schemas/config";
import { isDevTestOtpTarget } from "@/lib/auth/sms-config";
import { queryKeys } from "@/lib/queries/keys";

export function PhoneVerification({
  rewards, verified = false, onDone, onSkip,
}: {
  rewards: AppConfig["rewards"];
  verified?: boolean;
  onDone?: () => void;
  onSkip?: () => void;
}) {
  const queryClient = useQueryClient();
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [authenticatorCode, setAuthenticatorCode] = useState("");
  const [attempts, setAttempts] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const deadline = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(verified);
  const codeRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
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

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const canonical = await requestPhoneCode(sentTo ?? phone);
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

  async function verify() {
    if (!sentTo || attempts >= 3) return;
    setBusy(true);
    setError(null);
    try {
      await verifyPhoneCode(sentTo, code);
      setDone(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.authUser }),
        queryClient.invalidateQueries({ queryKey: queryKeys.myProfile }),
      ]);
      onDone?.();
    } catch (cause) {
      if (cause instanceof PhoneMfaRequiredError) setFactorId(cause.factorId);
      else setAttempts((n) => n + 1);
      setError(cause instanceof Error ? cause.message : "Could not verify the code. Try again.");
    } finally {
      setBusy(false);
    }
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
      <h2 id="phone-title" className="text-title-lg">{done ? "Phone verified" : "Add your phone"}</h2>
      <p className="text-body-md text-muted-foreground">
        {done ? "Your phone is verified. Support call-backs are available." : `Add phone, earn ${rewards.signupPoints} points (${credit}) in rental credit. Points are never paid out.`}
      </p>
      {isDevTestOtpTarget() ? (
        <p className="text-body-sm text-muted-foreground">
          Test mode: use 555-555-0100, code 000000. Test numbers do not earn signup credit.
        </p>
      ) : null}
      {error ? <Banner tone="error" title={error} /> : null}
      {done ? (
        <>
          <p role="status" className="text-body-md">
            {rewards.enabled ? "Your eligible signup credit is applied automatically, once per phone." : "Rewards are currently off. Your eligibility is saved for when rewards are enabled."}
          </p>
          {!onSkip ? <Button variant="secondary" onClick={() => { setDone(false); setSentTo(null); setError(null); }}>Change phone</Button> : null}
        </>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void (factorId ? verifyAuthenticator() : sentTo ? verify() : send()); }}>
          {factorId ? (
            <>
              <p className="text-body-md">Your account uses two-step verification. Enter your authenticator code to continue.</p>
              <FormField label="Authenticator code" required>
                {(p) => <Input {...p} ref={codeRef} value={authenticatorCode} onChange={(e) => { setAuthenticatorCode(e.target.value); setError(null); }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} />}
              </FormField>
              <Button type="submit" loading={busy} disabled={busy || !/^\d{6}$/.test(authenticatorCode)}>Verify authenticator</Button>
              <Button type="button" variant="link" disabled={busy} onClick={() => { setFactorId(null); setAuthenticatorCode(""); setError(null); }}>Back to phone</Button>
            </>
          ) : sentTo ? (
            <>
              <p className="text-body-md">Enter the code sent to {sentTo}.</p>
              <FormField label="6-digit SMS code" required>
                {(p) => <Input {...p} ref={codeRef} value={code} onChange={(e) => { setCode(e.target.value); setError(null); }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} />}
              </FormField>
              {attempts >= 3 ? <p role="alert">Three attempts used. Resend for a new code.</p> : null}
              <Button type="submit" loading={busy} disabled={busy || attempts >= 3 || !/^\d{6}$/.test(code)}>Verify phone</Button>
              <Button type="button" variant="secondary" disabled={busy || remaining > 0} onClick={() => void send()}>
                {remaining > 0 ? `Resend in ${remaining}s` : "Resend code"}
              </Button>
              <Button type="button" variant="link" disabled={busy} onClick={() => { setSentTo(null); setError(null); }}>Change number</Button>
            </>
          ) : (
            <>
              <FormField label="Phone number" hint="US numbers only. We'll text you a verification code." required>
                {(p) => <Input {...p} ref={phoneRef} type="tel" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setError(null); }} />}
              </FormField>
              <Button type="submit" loading={busy} disabled={busy}>Send code</Button>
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
    </section>
  );
}
