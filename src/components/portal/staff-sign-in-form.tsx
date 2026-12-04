"use client";

import { ArrowLeft, KeyRound, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { safeNextPath } from "@/lib/auth/redirect";
import {
  prepareStaffMfa,
  recordStaffSignIn,
  sendStaffEmailCode,
  staffErrorMessage,
  verifyStaffEmailCode,
  verifyStaffMfa,
  type StaffMfaSetup,
} from "@/lib/api/staff-auth";
import type { PortalId } from "./portal-nav";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

type Stage = "email" | "code" | "mfa";
type StaffMe = { role?: string; status?: string; ok?: boolean; code?: string } | null;

const ROLE: Record<PortalId, string> = { admin: "admin", control: "super_admin" };
const HOME: Record<PortalId, string> = { admin: "/admin", control: "/control" };
const LABEL: Record<PortalId, string> = { admin: "Admin", control: "Super Admin" };

/**
 * Separate staff sign-in flows. Each portal accepts only its own role; a Super Admin reaches
 * /admin from the Control shell with the same AAL2 session instead of signing in twice.
 */
export function StaffSignInForm({
  portal,
  demoEmail,
  next,
}: {
  portal: PortalId;
  demoEmail: string;
  next?: string;
}) {
  const router = useRouter();
  const destination = safeNextPath(next, HOME[portal]);
  const [stage, setStage] = useState<Stage>("email");
  const [email, setEmail] = useState(demoEmail);
  const [code, setCode] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [setup, setSetup] = useState<StaffMfaSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
        await sendStaffEmailCode(supabase, email.trim(), destination);
        setStage("code");
      } else if (stage === "code") {
        await verifyStaffEmailCode(supabase, email.trim(), code.trim());
        const factor = await prepareStaffMfa(supabase);
        setSetup(factor);
        setStage("mfa");
      } else {
        if (!setup) throw new Error("Authenticator setup was not completed. Start again.");
        await verifyStaffMfa(supabase, setup.factorId, mfaCode.trim());

        const me = await callStaffRpc<StaffMe>(supabase, "staff_me", {});
        if (!me || me.ok === false || me.status !== "active" || me.role !== ROLE[portal]) {
          await supabase.auth.signOut();
          throw new Error(
            `That account is not an active ${LABEL[portal]}. Use the ${LABEL[portal]} sign-in flow.`,
          );
        }
        await recordStaffSignIn(supabase);
        router.replace(destination);
      }
    } catch (err) {
      setError(staffErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const title =
    stage === "email" ? `${LABEL[portal]} sign in` : stage === "code" ? "Check your email" : "Authenticator code";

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
              Enter your {LABEL[portal]} email address. Only seeded staff accounts can sign in.
            </p>
            <div className="rounded-md bg-surface-low p-3 text-body-sm text-muted-foreground">
              <span className="block text-label-md text-foreground">Demo {LABEL[portal]} email</span>
              <code className="mt-1 block break-all font-mono">{demoEmail}</code>
            </div>
          </div>
        ) : null}
        {stage === "code" ? (
          <p className="mb-5 text-body-md text-muted-foreground">
            We sent a one-time code to <strong>{email}</strong>. It does not create a customer account.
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
          <label className="grid gap-2">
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
          </label>
          {error ? (
            <p role="alert" className="text-body-md text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? "Please wait…" : stage === "email" ? "Send code" : "Continue"}
          </Button>
        </form>
        <p className="mt-4 text-body-sm text-muted-foreground">
          {portal === "admin" ? (
            <>
              Super Admin? Use the{" "}
              <Link href="/control/sign-in" className="text-primary underline">
                Control center sign-in
              </Link>
              .
            </>
          ) : (
            <>
              Routine operations? Use the{" "}
              <Link href="/admin/sign-in" className="text-primary underline">
                Admin sign-in
              </Link>
              .
            </>
          )}
        </p>
      </div>
    </div>
  );
}
