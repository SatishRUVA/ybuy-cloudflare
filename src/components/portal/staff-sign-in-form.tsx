"use client";

import { ArrowLeft, KeyRound, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { safeNextPath } from "@/lib/auth/redirect";
import { useAppConfig } from "@/lib/queries/use-app-config";
import {
  prepareStaffMfa,
  recordStaffSignIn,
  sendStaffEmailCode,
  signInStaffWithGoogle,
  staffErrorMessage,
  verifyStaffEmailCode,
  verifyStaffMfa,
  type StaffMfaSetup,
} from "@/lib/api/staff-auth";
import { portalHome, type PortalId } from "./portal-nav";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { TurnstileCheck } from "@/components/auth/turnstile-check";

type Stage = "email" | "code" | "resume" | "mfa";
type StaffMe = { role?: string; status?: string; ok?: boolean; code?: string } | null;

/** Support agents and supervisors sign in to /admin; Admins sign in to /control. */
const ROLES: Record<PortalId, string[]> = { admin: ["agent", "admin"], control: ["super_admin"] };
const HOME: Record<PortalId, string> = { admin: "/admin", control: "/control" };
const LABEL: Record<PortalId, string> = { admin: "Support staff", control: "Admin" };

/**
 * Separate staff sign-in flows. Each portal accepts only its own roles; an Admin reaches
 * /admin from the Control shell with the same AAL2 session instead of signing in twice.
 */
export function StaffSignInForm({
  portal,
  demoEmail,
  next,
  resumeFromLink = false,
  tokenHash,
}: {
  portal: PortalId;
  demoEmail: string;
  next?: string;
  resumeFromLink?: boolean;
  tokenHash?: string;
}) {
  const router = useRouter();
  const { data: config, isError: configError } = useAppConfig();
  const googleEnabled = config?.auth.providers.some((provider) => provider.id === "google" && provider.enabled);
  const destination = safeNextPath(next, HOME[portal]);
  const [stage, setStage] = useState<Stage>(resumeFromLink ? "resume" : "email");
  const [email, setEmail] = useState(demoEmail);
  const [code, setCode] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [setup, setSetup] = useState<StaffMfaSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaVersion, setCaptchaVersion] = useState(0);

  async function signInWithGoogle() {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Staff sign-in is not configured for this environment.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await signInStaffWithGoogle(supabase, portal, destination);
    } catch (err) {
      setError(staffErrorMessage(err));
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Staff sign-in is not configured for this environment.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (stage === "email") {
        try {
          await sendStaffEmailCode(supabase, email.trim(), destination, portal, captchaToken ?? "");
        } finally {
          if (captchaToken) {
            setCaptchaToken(null);
            setCaptchaVersion((version) => version + 1);
          }
        }
        setStage("code");
      } else if (stage === "code") {
        await verifyStaffEmailCode(supabase, email.trim(), code.trim());
        const factor = await prepareStaffMfa(supabase);
        setSetup(factor);
        setStage("mfa");
      } else if (stage === "resume") {
        if (tokenHash) {
          const { error: verifyError } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
          if (verifyError) throw verifyError;
        }
        const { data: { user }, error: userError } = await supabase.auth.getUser();
        if (userError) throw userError;
        if (!user) throw new Error("This sign-in link could not be verified. Request a new one.");
        const factor = await prepareStaffMfa(supabase);
        setSetup(factor);
        setStage("mfa");
      } else {
        if (!setup) throw new Error("Authenticator setup was not completed. Start again.");
        await verifyStaffMfa(supabase, setup.factorId, mfaCode.trim());

        const me = await callStaffRpc<StaffMe>(supabase, "staff_me", {});
        if (!me || me.ok === false || me.status !== "active" || !ROLES[portal].includes(me.role ?? "")) {
          await supabase.auth.signOut();
          throw new Error(
            `That account is not an active ${LABEL[portal]}. Use the ${LABEL[portal]} sign-in flow.`,
          );
        }
        await recordStaffSignIn(supabase);
        router.replace(destination === HOME[portal] ? portalHome(portal, me.role) : destination);
      }
    } catch (err) {
      setError(staffErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const title =
    stage === "email" ? `${LABEL[portal]} sign in` : stage === "code" ? "Check your email" : stage === "resume" ? "Continue sign in" : "Authenticator code";

  return (
    <div data-portal={portal} className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12">
      <Link href="/" className="mb-8 inline-flex items-center gap-2 text-label-md text-primary">
        <ArrowLeft aria-hidden="true" className="size-4" /> Back to YBuy
      </Link>
      <div className="rounded-xl border border-border bg-card p-6 shadow-raised md:p-8">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-full bg-selected text-selected-foreground">
            {stage === "mfa" ? (
              <KeyRound aria-hidden="true" className="size-5" />
            ) : (
              <ShieldCheck aria-hidden="true" className="size-5" />
            )}
          </span>
          <div>
            <h1 className="text-headline-md text-foreground">{title}</h1>
            <p className="text-body-sm text-muted-foreground">
              {portal === "control" ? "Platform rules and access" : "Marketplace operations"}
            </p>
          </div>
        </div>

        {stage === "email" ? (
          <div className="mb-5 space-y-3">
            <p className="text-body-md text-muted-foreground">
              Use your {LABEL[portal]} account. Only authorized staff can access this portal.
            </p>
            {googleEnabled ? (
              <Button type="button" variant="secondary" disabled={busy} className="w-full" onClick={() => void signInWithGoogle()}>
                Continue with Google
              </Button>
            ) : null}
            {configError ? (
              <p role="alert" className="text-body-sm text-destructive-foreground">
                Google sign-in settings could not be loaded. You can use email instead.
              </p>
            ) : null}
            <div className="rounded-md bg-surface-low p-3 text-body-sm text-muted-foreground">
              <span className="block text-label-md text-foreground">Demo {LABEL[portal]} email</span>
              <code className="mt-1 block break-all font-mono">{demoEmail}</code>
            </div>
          </div>
        ) : null}
        {stage === "code" ? (
          <p className="mb-5 text-body-md text-muted-foreground">
            Open the sign-in link on this browser, or enter the one-time code sent to <strong>{email}</strong>.
          </p>
        ) : null}
        {stage === "resume" ? (
          <p className="mb-5 text-body-md text-muted-foreground">
            Continue to verify your identity with your authenticator app.
          </p>
        ) : null}
        {stage === "mfa" ? (
          <p className="mb-5 text-body-md text-muted-foreground">
            {setup && !setup.enrolled
              ? "Add this secret to your authenticator app, then enter the current six-digit code."
              : "Enter the current six-digit code from your authenticator app."}
          </p>
        ) : null}

        {setup && !setup.enrolled ? (
          <div className="mb-5 rounded-md bg-surface-low p-3">
            <p className="text-label-md text-foreground">Authenticator secret</p>
            <code className="mt-1 block break-all font-mono text-body-md">{setup.secret}</code>
          </div>
        ) : null}

        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          {stage !== "resume" ? <label className="grid gap-2">
            <span className="text-label-md text-foreground">
              {stage === "mfa" ? "Authenticator code" : stage === "code" ? "Email code" : `${LABEL[portal]} email`}
            </span>
            <Input
              type={stage === "email" ? "email" : "text"}
              inputMode={stage === "email" ? "email" : "numeric"}
              autoComplete={stage === "email" ? "email" : "one-time-code"}
              required
              value={stage === "email" ? email : stage === "code" ? code : mfaCode}
              onChange={(event) =>
                stage === "email"
                  ? setEmail(event.target.value)
                  : stage === "code"
                    ? setCode(event.target.value)
                    : setMfaCode(event.target.value)
              }
              placeholder={stage === "email" ? demoEmail : "000000"}
              aria-label={
                stage === "mfa" ? "Authenticator code" : stage === "code" ? "Email code" : `${LABEL[portal]} email`
              }
            />
          </label> : null}
          {stage === "email" ? <TurnstileCheck key={captchaVersion} onToken={setCaptchaToken} /> : null}
          {error ? (
            <p role="alert" className="text-body-md text-destructive-foreground">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? "Please wait…" : stage === "email" ? "Send sign-in email" : stage === "resume" ? "Continue to authenticator" : "Continue"}
          </Button>
          {stage === "resume" ? (
            <Button type="button" variant="secondary" disabled={busy} className="w-full" onClick={() => {
              setError(null);
              setStage("email");
            }}>
              Start again
            </Button>
          ) : null}
        </form>
        <p className="mt-4 text-body-sm text-muted-foreground">
          {portal === "admin" ? (
            <>
              Admin? Use the{" "}
              <Link href="/control/sign-in" className="text-primary underline">
                Control center sign-in
              </Link>
              .
            </>
          ) : (
            <>
              Support agent or supervisor? Use the{" "}
              <Link href="/admin/sign-in" className="text-primary underline">
                support staff sign-in
              </Link>
              .
            </>
          )}
        </p>
      </div>
    </div>
  );
}
