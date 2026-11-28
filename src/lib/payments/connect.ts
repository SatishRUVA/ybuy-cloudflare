import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import { deliverPendingEmails } from "@/lib/notifications/email";
import type { RpcClient } from "@/lib/search/service";
import { stripeCrypto } from "./stripe";

/**
 * Stripe Connect (Express) for owner payouts. Renter payments stay on the platform account
 * (lib/payments/checkout); this module only onboards owners and mirrors their account state.
 * The DB decides what "can be paid out" means (details submitted + payouts enabled) and pauses
 * or resumes listings in the same transaction (apply_connect_account_update).
 */
export class ConnectError extends Error {}

export type ConnectDeps = {
  /** Service-role Supabase client. */
  db: RpcClient;
  stripe: Stripe;
  siteUrl: string;
};

export const PayoutAccountSchema = z.object({
  accountId: z.string().startsWith("acct_"),
  detailsSubmitted: z.boolean(),
  payoutsEnabled: z.boolean(),
  chargesEnabled: z.boolean(),
  requirementsDue: z.array(z.string()),
});
export type PayoutAccount = z.infer<typeof PayoutAccountSchema>;

export const ConnectUpdateResultSchema = z.object({
  outcome: z.enum(["updated", "duplicate", "stale", "unknown_account"]),
  ownerId: z.uuid().optional(),
  payoutsEnabled: z.boolean().optional(),
  changed: z.boolean().optional(),
  paused: z.number().int().optional(),
  resumed: z.number().int().optional(),
  emailQueued: z.boolean().optional(),
});
export type ConnectUpdateResult = z.infer<typeof ConnectUpdateResultSchema>;

async function call(db: RpcClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new ConnectError(`${fn}: ${error.message}`);
  return data;
}

/** The owner's stored payout account, or null before onboarding starts. */
export async function getPayoutAccount(db: RpcClient, ownerId: string): Promise<PayoutAccount | null> {
  const data = await call(db, "payout_account_for", { p_owner: ownerId });
  return data ? PayoutAccountSchema.parse(data) : null;
}

/**
 * Returns the owner's connected account (Accounts v2, Express dashboard), creating it once. The Stripe idempotency key is per
 * owner, so a retry after a failed DB write gets the same account back; record_payout_account
 * keeps the first account stored.
 */
/** What YBuy already knows about the owner; sent to Stripe so onboarding starts prefilled. */
export type ConnectOwner = {
  id: string;
  email: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  city?: string | null;
  postalCode?: string | null;
  /** Public profile URL; sent only when it is a real https URL (Stripe rejects localhost). */
  profileUrl?: string | null;
};

const PRODUCT_DESCRIPTION =
  "Peer-to-peer rental of personal equipment (tools, outdoor and party gear) through the YBuy marketplace.";

/** Accounts v2 create params for an owner: individual, prefilled from the YBuy profile. */
export function connectAccountParams(owner: ConnectOwner) {
  const hasName = Boolean(owner.firstName && owner.lastName);
  const individual = {
    ...(owner.firstName ? { given_name: owner.firstName } : {}),
    ...(owner.lastName ? { surname: owner.lastName } : {}),
    ...(owner.email ? { email: owner.email } : {}),
    ...(owner.phone ? { phone: owner.phone } : {}),
    ...(owner.city || owner.postalCode
      ? {
          address: {
            country: "us" as const,
            ...(owner.city ? { city: owner.city } : {}),
            ...(owner.postalCode ? { postal_code: owner.postalCode } : {}),
          },
        }
      : {}),
  };
  const https = owner.profileUrl?.startsWith("https://") && !/localhost|127\.0\.0\.1/.test(owner.profileUrl);
  return {
    ...(owner.email ? { contact_email: owner.email } : {}),
    display_name: hasName ? `${owner.firstName} ${owner.lastName}` : (owner.email ?? `YBuy owner ${owner.id.slice(0, 8)}`),
    dashboard: "express" as const,
    identity: { country: "us" as const, entity_type: "individual" as const, individual },
    defaults: {
      responsibilities: { fees_collector: "application" as const, losses_collector: "application" as const },
      profile: {
        product_description: PRODUCT_DESCRIPTION,
        ...(https ? { business_url: owner.profileUrl as string } : {}),
      },
    },
    configuration: {
      recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
    },
    metadata: { owner_id: owner.id },
  };
}

export async function ensureConnectAccount(
  deps: Pick<ConnectDeps, "db" | "stripe">,
  owner: ConnectOwner,
): Promise<{ account: PayoutAccount; created: boolean }> {
  const existing = await getPayoutAccount(deps.db, owner.id);
  if (existing) return { account: existing, created: false };
  // Accounts v2: a recipient that receives transfers (separate charges and transfers), Express
  // dashboard, platform owns fees and negative balances. Later reads and account links stay on v1,
  // which works with v2-created accounts.
  const acct = await deps.stripe.v2.core.accounts.create(connectAccountParams(owner), {
    idempotencyKey: `connect-account:${owner.id}`,
  });
  const stored = PayoutAccountSchema.parse(
    await call(deps.db, "record_payout_account", { p_owner: owner.id, p_account_id: acct.id }),
  );
  return { account: stored, created: stored.accountId === acct.id };
}

/** One-time Stripe-hosted onboarding link; expired links come back through /owner/connect/refresh. */
export async function createOnboardingLink(
  deps: Pick<ConnectDeps, "stripe" | "siteUrl">,
  accountId: string,
): Promise<string> {
  const base = deps.siteUrl.replace(/\/$/, "");
  const link = await deps.stripe.accountLinks.create({
    account: accountId,
    type: "account_onboarding",
    refresh_url: `${base}/owner/connect/refresh`,
    return_url: `${base}/owner/connect/return`,
    // Ask only for what is due now; later requirements are collected when Stripe asks for them.
    collection_options: { fields: "currently_due", future_requirements: "omit" },
  });
  return link.url;
}

/** apply_connect_account_update arguments for an account's state at a point in time. */
export function accountUpdateArgs(
  account: Pick<Stripe.Account, "id" | "details_submitted" | "payouts_enabled" | "charges_enabled"> &
    Partial<Pick<Stripe.Account, "requirements">>,
  observedAt: Date,
  event?: { id: string; type: string },
): Record<string, unknown> {
  return {
    p_account_id: account.id,
    p_details_submitted: account.details_submitted ?? false,
    p_payouts_enabled: account.payouts_enabled ?? false,
    p_charges_enabled: account.charges_enabled ?? false,
    p_requirements_due: account.requirements?.currently_due ?? [],
    p_observed_at: observedAt.toISOString(),
    p_event_id: event?.id ?? null,
    p_event_type: event?.type ?? null,
  };
}

async function applyUpdate(deps: ConnectDeps, args: Record<string, unknown>): Promise<ConnectUpdateResult> {
  const result = ConnectUpdateResultSchema.parse(await call(deps.db, "apply_connect_account_update", args));
  if (result.emailQueued) {
    try {
      await deliverPendingEmails(deps.db, { siteUrl: deps.siteUrl });
    } catch (err) {
      // The email stays queued; payment reconciliation sends it on its next run.
      console.error("[connect] email delivery failed", { ownerId: result.ownerId, err });
    }
  }
  return result;
}

/** Reads the account from Stripe and applies it (onboarding return page). */
export async function syncAccountFromStripe(deps: ConnectDeps, accountId: string): Promise<ConnectUpdateResult> {
  const account = await deps.stripe.accounts.retrieve(accountId);
  return applyUpdate(deps, accountUpdateArgs(account, new Date()));
}

/** Verifies the Stripe-Signature header of the Connect endpoint (throws on a bad signature). */
export function verifyConnectEvent(
  stripe: Stripe,
  rawBody: string,
  signature: string,
  secret: string,
): Promise<Stripe.Event> {
  return stripe.webhooks.constructEventAsync(rawBody, signature, secret, undefined, stripeCrypto);
}

/**
 * Connect webhook handler. account.updated carries the account; a deauthorized application
 * means we can no longer pay out, so it is applied as "nothing enabled". Other types are ignored.
 */
export async function handleConnectEvent(event: Stripe.Event, deps: ConnectDeps): Promise<ConnectUpdateResult | { outcome: "ignored" }> {
  const observedAt = new Date(event.created * 1000);
  if (event.type === "account.updated") {
    const account = event.data.object as Stripe.Account;
    return applyUpdate(deps, accountUpdateArgs(account, observedAt, event));
  }
  if (event.type === "account.application.deauthorized" && event.account) {
    return applyUpdate(
      deps,
      accountUpdateArgs(
        { id: event.account, details_submitted: false, payouts_enabled: false, charges_enabled: false },
        observedAt,
        event,
      ),
    );
  }
  return { outcome: "ignored" };
}
