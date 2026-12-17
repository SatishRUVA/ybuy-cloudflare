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
/** Where a sign-in form lives: the three staff apps, plus the legacy control center (Admins). */
export type SignInTarget = "support" | "supervisor" | "admin" | "control";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { TurnstileCheck } from "@/components/auth/turnstile-check";

type Stage = "email" | "code" | "resume" | "mfa";
type StaffMe = { role?: string; status?: string; ok?: boolean; code?: string; switchRoles?: string[] } | null;

/** Each staff app accepts only its own role (docs/staff-apps-scenarios.md F1). */
const ROLES: Record<SignInTarget, string[]> = { support: ["agent"], supervisor: ["admin"], admin: ["super_admin"], control: ["super_admin"] };
const HOME: Record<SignInTarget, string> = { support: "/support", supervisor: "/supervisor", admin: "/admin", control: "/control" };
const LABEL: Record<SignInTarget, string> = { support: "Support agent", supervisor: "Support supervisor", admin: "Admin", control: "Admin" };
const APP: Record<SignInTarget, string> = { support: "YBuy Support", supervisor: "YBuy Support", admin: "YBuy Admin", control: "YBuy Admin" };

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
  portal: SignInTarget;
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
        // Google sign-ins skip YBuy's authenticator (owner decision); the database checks the same rule.
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aal?.currentAuthenticationMethods?.some((m) => typeof m !== "string" && m.method === "oauth")) {
          await finish(supabase);
          return;
        }
        const factor = await prepareStaffMfa(supabase);
        setSetup(factor);
        setStage("mfa");
      } else {
        if (!setup) throw new Error("Authenticator setup was not completed. Start again.");
        await verifyStaffMfa(supabase, setup.factorId, mfaCode.trim());
        await finish(supabase);
      }
    } catch (err) {
      setError(staffErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /** Checks the staff role for this app (switching owner-testing accounts), then opens the app. */
  async function finish(supabase: NonNullable<ReturnType<typeof getSupabaseBrowserClient>>) {
    const me = await callStaffRpc<StaffMe>(supabase, "staff_me", {});
    // Owner-testing accounts switch to this app's role on sign-in (the server checks switch_roles).
    const want = ROLES[portal][0];
    if (me && me.status === "active" && want && !ROLES[portal].includes(me.role ?? "") && (me.switchRoles ?? []).includes(want)) {
      await callStaffRpc(supabase, "staff_switch_role", { p_role: want });
      me.role = want;
    }
    if (!me || me.ok === false || me.status !== "active" || !ROLES[portal].includes(me.role ?? "")) {
      await supabase.auth.signOut();
      throw new Error(
        `That account is not an active ${LABEL[portal]}. Use the ${LABEL[portal]} sign-in flow.`,
      );
    }
    await recordStaffSignIn(supabase);
    router.replace(destination);
  }

  const title =
    stage === "email" ? `${LABEL[portal]} sign in` : stage === "code" ? "Check your email" : stage === "resume" ? "Continue sign in" : "Authenticator code";

  return (
    <div {...(portal === "control" ? { "data-portal": "control" } : { "data-staff-app": portal })} className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12">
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
              {APP[portal]}
            </p>
          </div>
        </div>

        {stage === "email" ? (
          <div className="mb-5 space-y-3">
            <p className="text-body-md text-muted-foreground">
              Use your {LABEL[portal]} account. Only authorized staff can access this app.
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
            {busy ? "Please wait…" : stage === "email" ? "Send sign-in email" : "Continue"}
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
        <nav aria-label="Other staff sign-ins" className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-muted-foreground">
          {(["support", "supervisor", "admin"] as const).filter((t) => t !== portal).map((t) => (
            <Link key={t} href={`/${t}/sign-in`} className="inline-flex min-h-11 items-center text-primary underline">
              {LABEL[t]} sign-in
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
