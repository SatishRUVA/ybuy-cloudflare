import "server-only";
import { getPaymentsEnv } from "@/lib/env.server";

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the request carries `Authorization: Bearer CRON_SECRET` (pg_cron via pg_net). */
export function cronAuthorized(request: Request): boolean {
  const secret = getPaymentsEnv().cronSecret;
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return Boolean(secret) && sameSecret(token, secret ?? "");
}
