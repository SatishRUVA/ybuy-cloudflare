"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, MailCheck, MailWarning, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useCountdown } from "@/components/auth/use-countdown";
import { AuthErrorBanner } from "@/components/auth/auth-error-banner";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/status-pill";
import { AuthError, requestEmailVerification, type AuthUserSummary } from "@/lib/api/auth";
import type { AuthErrorCode } from "@/lib/auth/errors";
import { queryKeys } from "@/lib/queries/keys";
import { EmailSignInSchema, type EmailSignInValues } from "@/lib/validation/auth";

const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  facebook: "Facebook",
  email: "email link",
};

type Props = {
  user: AuthUserSummary;
  resendSeconds: number;
  /** Error code passed back by /auth/confirm (?email_error=). */
  initialError: AuthErrorCode | null;
  justVerified: boolean;
};

/** Email check (replaces the SMS step of screen 00b). */
export function EmailCard({ user, resendSeconds, initialError, justVerified }: Props) {
  const queryClient = useQueryClient();
  const [sentTo, setSentTo] = useState<string | null>(user.pendingEmail);
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [error, setError] = useState<AuthErrorCode | null>(initialError);
  const [checking, setChecking] = useState(false);
  const remaining = useCountdown(resendAt);
  const form = useForm<EmailSignInValues>({
    resolver: zodResolver(EmailSignInSchema),
    defaultValues: { email: user.email ?? "" },
  });

  async function send(email: string) {
    setError(null);
    try {
      await requestEmailVerification(email);
      setSentTo(email);
      setResendAt(Date.now() + resendSeconds * 1000);
    } catch (err) {
      setError(err instanceof AuthError ? err.code : "unknown");
    }
  }

  async function recheck() {
    setChecking(true);
    await queryClient.invalidateQueries({ queryKey: queryKeys.authUser });
    setChecking(false);
  }

  if (user.emailConfirmed && user.email) {
    const via = user.provider ? PROVIDER_NAMES[user.provider] : null;
    return (
      <section
        aria-labelledby="email-title"
        className="flex items-center gap-4 rounded-xl border border-border bg-card p-5"
      >
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-selected text-primary">
          <MailCheck aria-hidden="true" className="size-6" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="email-title" className="text-title-md text-foreground">
              Email confirmed
            </h2>
            <StatusPill tone="success" icon={CircleCheck}>
              Confirmed
            </StatusPill>
          </div>
          <p className="truncate text-body-md text-muted-foreground">
            {user.email}
            {via ? ` · Linked via ${via}` : ""}
          </p>
        </div>
        {justVerified ? (
          <span className="sr-only" role="status">
            Email verified
          </span>
        ) : null}
      </section>
    );
  }

  return (
    <section
      aria-labelledby="email-title"
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 id="email-title" className="text-title-md text-foreground">
            Email verification
          </h2>
          <p className="text-body-md text-muted-foreground">
            We use email for booking confirmations and handoff PINs. Confirm the address you check
            most.
          </p>
        </div>
        <StatusPill tone="warning" icon={MailWarning}>
          Pending
        </StatusPill>
      </div>
      {error ? <AuthErrorBanner code={error} /> : null}
      {sentTo ? (
        <>
          <Banner
            tone="success"
            icon={MailCheck}
            title="Check your inbox"
            description={
              <>
                Open the link we sent to <strong className="break-all">{sentTo}</strong> to confirm
                it. You can keep filling in your profile meanwhile.
              </>
            }
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => void recheck()} loading={checking}>
              {checking ? null : <RefreshCw aria-hidden="true" />}
              I&apos;ve confirmed it
            </Button>
            <Button
              variant="link"
              size="sm"
              disabled={remaining > 0}
              onClick={() => void send(sentTo)}
            >
              {remaining > 0 ? `Resend in ${remaining}s` : "Resend link"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSentTo(null)}>
              Use a different email
            </Button>
          </div>
        </>
      ) : (
        <form
          noValidate
          onSubmit={form.handleSubmit((v) => send(v.email))}
          className="flex flex-col gap-3 sm:flex-row sm:items-start"
        >
          <FormField
            label="Email"
            error={form.formState.errors.email?.message}
            required
            className="flex-1"
          >
            {(p) => <Input {...p} {...form.register("email")} type="email" autoComplete="email" />}
          </FormField>
          <Button
            type="submit"
            variant="secondary"
            loading={form.formState.isSubmitting}
            className="sm:mt-6.5"
          >
            Send verification link
          </Button>
        </form>
      )}
    </section>
  );
}
