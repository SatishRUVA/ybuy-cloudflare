import type { Quote } from "@/lib/quote/schema";
import { formatCents } from "@/lib/search/format";

/**
 * Most the renter could owe for damage, from the server quote. The declared value is a ceiling,
 * not an automatic amount.
 */
export function LiabilityNote({ liability }: { liability: Quote["liability"] }) {
  return (
    <div className="flex flex-col gap-1 text-body-sm text-muted-foreground" data-testid="liability-note">
      <p>
        Declared item value <span className="text-foreground">{formatCents(liability.declaredValueCents)}</span>.
        This is a ceiling, not an amount you&apos;ll be charged.
      </p>
      <p>
        Without protection, damage claims are capped at{" "}
        <span className="text-foreground">{formatCents(liability.withoutProtectionMaxCents)}</span>
        {liability.withProtectionMaxCents !== null ? (
          <>
            ; with protection you pay at most{" "}
            <span className="text-foreground">{formatCents(liability.withProtectionMaxCents)}</span> per claim
          </>
        ) : null}
        .
      </p>
    </div>
  );
}
