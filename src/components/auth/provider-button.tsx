"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

type OAuthProvider = "google" | "apple" | "facebook";

const LABELS: Record<OAuthProvider, string> = {
  google: "Continue with Google",
  apple: "Continue with Apple",
  facebook: "Continue with Facebook",
};

/**
 * Official brand marks, served from /public/brand. Add the files from each provider's brand kit
 * (see public/brand/README.md); until a file exists the button shows its label only.
 */
const BRAND_ICONS: Record<OAuthProvider, string> = {
  google: "/brand/google.svg",
  apple: "/brand/apple.svg",
  facebook: "/brand/facebook.svg",
};

/** Outlined OAuth button: brand mark + label, centred (sign-in screen 00). */
export function ProviderButton({
  provider,
  onClick,
  loading,
  disabled,
}: {
  provider: OAuthProvider;
  onClick: () => void;
  loading: boolean;
  disabled: boolean;
}) {
  const [iconMissing, setIconMissing] = useState(false);
  return (
    <Button
      variant="secondary"
      size="lg"
      className="w-full gap-3 font-medium hover:text-foreground"
      onClick={onClick}
      loading={loading}
      disabled={disabled}
      data-provider={provider}
    >
      {loading || iconMissing ? null : (
        // eslint-disable-next-line @next/next/no-img-element -- tiny static SVG; no optimisation needed
        <img
          src={BRAND_ICONS[provider]}
          alt=""
          width={20}
          height={20}
          className="size-5 shrink-0"
          onError={() => setIconMissing(true)}
        />
      )}
      {loading ? "Redirecting…" : LABELS[provider]}
    </Button>
  );
}
