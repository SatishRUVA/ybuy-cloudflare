"use client";

import { Turnstile } from "@marsidev/react-turnstile";
import { useState } from "react";
import { publicEnv } from "@/lib/env";

export function TurnstileCheck({ onToken }: { onToken: (token: string | null) => void }) {
  const [failed, setFailed] = useState(false);
  const siteKey = publicEnv.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  if (!siteKey) {
    return <p role="alert" className="text-body-sm text-destructive-foreground">Security check is unavailable. Please try again later.</p>;
  }
  function fail() {
    onToken(null);
    setFailed(true);
  }
  return (
    <>
      <Turnstile
        siteKey={siteKey}
        onSuccess={(token) => {
          setFailed(false);
          onToken(token);
        }}
        onExpire={() => onToken(null)}
        onError={fail}
        onTimeout={fail}
        onUnsupported={fail}
        scriptOptions={{ onError: fail }}
        options={{ size: "flexible" }}
      />
      {failed ? (
        <p role="alert" className="text-body-sm text-destructive-foreground">
          Security check failed. Check your connection, refresh the page, and try again.
        </p>
      ) : null}
    </>
  );
}
