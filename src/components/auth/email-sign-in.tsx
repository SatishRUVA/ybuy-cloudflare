"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { MailCheck } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { AuthError, sendEmailSignIn, verifyEmailCode } from "@/lib/api/auth";
import { getMyProfile } from "@/lib/api/profile";
import { AUTH_ERRORS, type AuthErrorCode } from "@/lib/auth/errors";
import { onboardingUrl, safeNextPath } from "@/lib/auth/redirect";
import { queryKeys } from "@/lib/queries/keys";
import {
  EmailCodeSchema,
  EmailSignInSchema,
  type EmailCodeValues,
  type EmailSignInValues,
} from "@/lib/validation/auth";
import { AuthErrorBanner } from "./auth-error-banner";
import { useCountdown } from "./use-countdown";
import { TurnstileCheck } from "./turnstile-check";

type Props = { next: string | null; resendSeconds: number; disabled?: boolean };

function codeOf(err: unknown): AuthErrorCode {
  return err instanceof AuthError ? err.code : "unknown";
}

/**
 * Passwordless email sign-in: one email with a link AND a 6-digit code. The code path lets people
 * finish on the same device even if their email app opens links elsewhere.
 */
export function EmailSignIn({ next, resendSeconds, disabled }: Props) {
  const queryClient = useQueryClient();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [error, setError] = useState<AuthErrorCode | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaVersion, setCaptchaVersion] = useState(0);
  const remaining = useCountdown(resendAt);

  const emailForm = useForm<EmailSignInValues>({
    resolver: zodResolver(EmailSignInSchema),
    defaultValues: { email: "" },
  });
  const codeForm = useForm<EmailCodeValues>({
    resolver: zodResolver(EmailCodeSchema),
    defaultValues: { code: "" },
  });

  async function send(email: string) {
    setError(null);
    try {
      await sendEmailSignIn(email, captchaToken ?? "", next);
      setSentTo(email);
      setResendAt(Date.now() + resendSeconds * 1000);
      codeForm.reset();
    } catch (err) {
      setError(codeOf(err));
    } finally {
      if (captchaToken) {
        setCaptchaToken(null);
        setCaptchaVersion((version) => version + 1);
      }
    }
  }

  async function verify({ code }: EmailCodeValues) {
    if (!sentTo) return;
    setError(null);
    try {
      await verifyEmailCode(sentTo, code);
      await queryClient.invalidateQueries({ queryKey: queryKeys.viewer });
      const dest = safeNextPath(next, "/activity");
      const profile = await getMyProfile().catch(() => null);
      // Full navigation: the client router may hold redirects prefetched while signed out.
      window.location.assign(profile?.onboardingCompleted ? dest : onboardingUrl(dest));
    } catch (err) {
      const c = codeOf(err);
      if (c === "code_invalid")
        codeForm.setError("code", { message: AUTH_ERRORS.code_invalid.title + "." });
      else setError(c);
    }
  }

  if (!sentTo) {
    return (
      <form
        noValidate
        onSubmit={emailForm.handleSubmit((v) => send(v.email))}
        className="flex flex-col gap-3"
      >
        {error ? <AuthErrorBanner code={error} /> : null}
        <FormField label="Email" error={emailForm.formState.errors.email?.message} required>
          {(p) => (
            <Input
              {...p}
              {...emailForm.register("email")}
              type="email"
              autoComplete="email"
              inputMode="email"
              placeholder="you@example.com"
              disabled={disabled}
            />
          )}
        </FormField>
        <TurnstileCheck key={captchaVersion} onToken={setCaptchaToken} />
        <Button
          type="submit"
          variant="secondary"
          size="lg"
          loading={emailForm.formState.isSubmitting}
          disabled={disabled}
        >
          {emailForm.formState.isSubmitting ? "Sending…" : "Email me a sign-in link"}
        </Button>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Banner
        tone="success"
        icon={MailCheck}
        title="Check your inbox"
        description={
          <>
            We sent a sign-in link and a 6-digit code to{" "}
            <strong className="break-all">{sentTo}</strong>. The link works once and expires in an
            hour.
          </>
        }
      />
      {error ? <AuthErrorBanner code={error} /> : null}
      <TurnstileCheck key={captchaVersion} onToken={setCaptchaToken} />
      <form noValidate onSubmit={codeForm.handleSubmit(verify)} className="flex flex-col gap-3">
        <FormField label="6-digit code" error={codeForm.formState.errors.code?.message} required>
          {(p) => (
            <Input
              {...p}
              {...codeForm.register("code")}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className="text-title-lg tracking-widest tabular-nums"
            />
          )}
        </FormField>
        <Button type="submit" size="lg" loading={codeForm.formState.isSubmitting}>
          {codeForm.formState.isSubmitting ? "Verifying…" : "Verify code"}
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="link" size="sm" disabled={remaining > 0} onClick={() => void send(sentTo)}>
          {remaining > 0 ? `Resend email in ${remaining}s` : "Resend email"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setSentTo(null);
            setError(null);
            setResendAt(null);
          }}
        >
          Use a different email
        </Button>
      </div>
    </div>
  );
}
