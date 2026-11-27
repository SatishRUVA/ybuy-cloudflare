"use client";

import { ShieldCheck, UserCheck } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { AuthError, signInWithProvider } from "@/lib/api/auth";
import type { AuthProviderId } from "@/lib/api/schemas/config";
import { isAuthErrorCode, type AuthErrorCode } from "@/lib/auth/errors";
import { isSupabaseConfigured } from "@/lib/env";
import { useAppConfig } from "@/lib/queries/use-app-config";
import { AuthErrorBanner } from "./auth-error-banner";
import { EmailSignIn } from "./email-sign-in";
import { ProviderButton } from "./provider-button";

type OAuthProvider = Exclude<AuthProviderId, "email">;

const PROVIDER_NAMES: Record<OAuthProvider, string> = {
  google: "Google",
  apple: "Apple",
  facebook: "Facebook",
};

/** Sign-in card (screen 00): OAuth buttons and passwordless email, each shown only if enabled in config. */
export function SignInCard() {
  const params = useSearchParams();
  const next = params.get("next");
  const urlError = params.get("error");
  const { data: config, isError: configFailed, refetch } = useAppConfig();
  const [pending, setPending] = useState<OAuthProvider | null>(null);
  const [error, setError] = useState<AuthErrorCode | null>(
    isAuthErrorCode(urlError) ? urlError : isSupabaseConfigured ? null : "auth_unavailable",
  );

  const enabled = (id: AuthProviderId) =>
    config?.auth.providers.some((p) => p.id === id && p.enabled) ?? false;
  const oauth = (["google", "apple", "facebook"] as const).filter(enabled);
  const unavailable = !isSupabaseConfigured;
  const methodNames = [
    ...oauth.map((p) => PROVIDER_NAMES[p]),
    ...(enabled("email") ? ["email"] : []),
  ];
  const methodsCopy =
    methodNames.length > 1
      ? `${methodNames.slice(0, -1).join(", ")} or ${methodNames[methodNames.length - 1]}`
      : (methodNames[0] ?? "");

  async function startOAuth(provider: OAuthProvider) {
    setError(null);
    setPending(provider);
    try {
      await signInWithProvider(provider, next);
      // Success navigates away; keep the button busy until the browser leaves.
    } catch (err) {
      setPending(null);
      setError(err instanceof AuthError ? err.code : "unknown");
    }
  }

  return (
    <section
      aria-labelledby="sign-in-title"
      className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-card md:p-8"
    >
      <div className="flex flex-col gap-2">
        <StatusPill tone="info" icon={UserCheck} className="self-start">
          Step 1 of 2 · Sign in
        </StatusPill>
        <h1 id="sign-in-title" className="text-headline-lg text-foreground">
          Sign in to YBuy
        </h1>
        <p className="text-body-md text-muted-foreground">
          Continue with {methodsCopy}. First-time neighbors set up their profile and verify their
          email next.
        </p>
      </div>

      {error ? <AuthErrorBanner code={error} /> : null}

      {configFailed ? (
        <Banner
          tone="error"
          title="We couldn't load sign-in options"
          description="Check your connection and try again."
          action={
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Try again
            </Button>
          }
        />
      ) : !config ? (
        <div
          aria-busy="true"
          aria-label="Loading sign-in options"
          role="status"
          className="flex flex-col gap-3"
        >
          <Skeleton className="h-13 w-full" />
          <Skeleton className="h-13 w-full" />
          <Skeleton className="h-13 w-full" />
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3">
            {oauth.map((p) => (
              <ProviderButton
                key={p}
                provider={p}
                loading={pending === p}
                disabled={unavailable || (pending !== null && pending !== p)}
                onClick={() => void startOAuth(p)}
              />
            ))}
          </div>
          {enabled("email") ? (
            <>
              <div
                className="flex items-center gap-3 text-label-md text-muted-foreground"
                aria-hidden="true"
              >
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
              <EmailSignIn
                next={next}
                resendSeconds={config.auth.emailResendSeconds}
                disabled={unavailable}
              />
            </>
          ) : null}
        </>
      )}

      <div className="flex gap-3 rounded-lg border border-success/30 bg-success-container p-4 text-body-md text-success">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        <p>Every neighbor has a verified email before any handoff.</p>
      </div>

      <p className="text-center text-label-sm text-muted-foreground">
        By continuing, you agree to YBuy&apos;s{" "}
        <Link
          href={config?.legal.termsUrl ?? "/legal/terms"}
          className="underline underline-offset-2 hover:text-primary"
        >
          Terms of Service
        </Link>{" "}
        and{" "}
        <Link
          href={config?.legal.privacyUrl ?? "/legal/privacy"}
          className="underline underline-offset-2 hover:text-primary"
        >
          Privacy Policy
        </Link>
        .
      </p>
    </section>
  );
}
