import Link from "next/link";
import { AlertTriangle, Lock, ShieldAlert } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import type { PortalId } from "./portal-nav";

type Kind = "mfa" | "no_access" | "error";

const COPY: Record<Kind, { icon: typeof Lock; title: string; description: string }> = {
  mfa: {
    icon: ShieldAlert,
    title: "Authenticator required",
    description: "Sign in again and confirm a TOTP code before using staff tools.",
  },
  no_access: {
    icon: Lock,
    title: "No access",
    description: "Your staff role doesn't include this page, or this account isn't active staff.",
  },
  error: {
    icon: AlertTriangle,
    title: "Staff services unavailable",
    description: "We could not confirm your staff session. Check your connection and sign in again.",
  },
};

export function PortalMessage({ kind, portal = "admin" }: { kind: Kind; portal?: PortalId }) {
  const copy = COPY[kind];
  return (
    <div className="mx-auto max-w-xl py-12">
      <EmptyState
        icon={copy.icon}
        title={copy.title}
        description={copy.description}
        action={
          <Link
            href={`/${portal}/sign-in`}
            className="inline-flex min-h-12 items-center rounded-md bg-primary px-4 text-label-lg text-primary-foreground hover:bg-primary-strong"
          >
            Go to staff sign-in
          </Link>
        }
      />
    </div>
  );
}
