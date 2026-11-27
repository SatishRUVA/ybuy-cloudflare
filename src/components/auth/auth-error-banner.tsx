import { AUTH_ERRORS, type AuthErrorCode } from "@/lib/auth/errors";
import { Banner } from "@/components/ui/banner";

export function AuthErrorBanner({ code, className }: { code: AuthErrorCode; className?: string }) {
  const e = AUTH_ERRORS[code];
  return <Banner tone={e.tone} title={e.title} description={e.description} className={className} />;
}
