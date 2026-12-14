"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { apiCall, ApiError, errorText } from "@/lib/api/call";
import { updateMyProfile } from "@/lib/api/profile";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { useLocation } from "@/lib/location/location-context";
import { placeName } from "@/lib/location/places";
import { queryKeys } from "@/lib/queries/keys";
import { useMyProfile } from "@/lib/queries/use-profile";
import { useAuthUser } from "@/lib/queries/use-profile";
import { useAppConfig } from "@/lib/queries/use-app-config";
import { PhoneVerification } from "@/components/onboarding/phone-verification";
import { StripeDashboardButton } from "@/components/owner/stripe-dashboard-button";
import type { PayoutAccount } from "@/lib/payments/connect";
import type { PaidReceiptPage } from "@/lib/receipt/schema";
import { PointsBalance } from "./points-balance";
import { BlockedPeople } from "./blocked-people";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const h2 = "text-title-lg text-foreground";

function ProfileSection({ returnTo }: { returnTo: string }) {
  const profile = useMyProfile();
  const auth = useAuthUser();
  const hydrated = useHydrated();
  const config = useAppConfig();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [v, setV] = useState({ firstName: "", lastName: "", city: "", postalCode: "" });
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const p = hydrated ? profile.data : undefined;
  useEffect(() => {
    if (p) setV({ firstName: p.firstName ?? "", lastName: p.lastName ?? "", city: p.city ?? "", postalCode: p.postalCode ?? "" });
  }, [p]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setMsg(null);
    try {
      await updateMyProfile({
        firstName: v.firstName.trim(),
        lastName: v.lastName.trim(),
        city: v.city.trim(),
        postalCode: v.postalCode.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.myProfile });
      await queryClient.invalidateQueries({ queryKey: queryKeys.viewer });
      setMsg({ tone: "success", text: "Saved." });
      if (returnTo) router.push(returnTo);
    } catch {
      setMsg({ tone: "error", text: "We couldn't save that. Check the fields and try again." });
    } finally {
      setPending(false);
    }
  }
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <section aria-labelledby="profile-h" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="profile-h" className={h2}>Profile</h2>
        {p?.id ? <PointsBalance userId={p.id} /> : null}
      </div>
      <form onSubmit={(e) => void save(e)} className="grid max-w-xl gap-3 sm:grid-cols-2">
        {msg ? <Banner tone={msg.tone} title={msg.text} className="sm:col-span-2" /> : null}
        <FormField label="First name" required>
          {(c) => <Input {...c} value={v.firstName} maxLength={50} onChange={set("firstName")} autoComplete="given-name" />}
        </FormField>
        <FormField label="Last name" required>
          {(c) => <Input {...c} value={v.lastName} maxLength={50} onChange={set("lastName")} autoComplete="family-name" />}
        </FormField>
        <FormField label="City" required>
          {(c) => <Input {...c} value={v.city} maxLength={60} onChange={set("city")} autoComplete="address-level2" />}
        </FormField>
        <FormField label="ZIP code" required>
          {(c) => <Input {...c} value={v.postalCode} inputMode="numeric" maxLength={10} onChange={set("postalCode")} autoComplete="postal-code" />}
        </FormField>
        <Button type="submit" className="self-start" disabled={pending || !p}>
          {pending ? "Saving…" : "Save profile"}
        </Button>
      </form>
      {hydrated && config.data && auth.data ? (
        <PhoneVerification rewards={config.data.rewards} verified={auth.data.phoneConfirmed} verifiedPhone={p?.phone} onDone={returnTo ? () => router.push(returnTo) : undefined} />
      ) : <p role="status">{hydrated && (config.isError || auth.isError) ? "Could not load phone verification. Reload to try again." : "Loading phone verification..."}</p>}
    </section>
  );
}

function ReceiptsSection({ receipts, returnTo }: { receipts: PaidReceiptPage; returnTo: string }) {
  const pageHref = (page: number) => {
    const query = new URLSearchParams({ receiptsPage: String(page) });
    if (returnTo) query.set("next", returnTo);
    return `/account?${query.toString()}`;
  };
  const date = (value: string) =>
    new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value));
  const lastPage = Math.max(1, Math.ceil(receipts.total / receipts.pageSize));

  return (
    <section aria-labelledby="receipts-h" className={card}>
      <h2 id="receipts-h" className={h2}>Receipts</h2>
      {receipts.items.length === 0 ? (
        <p className="text-body-md text-muted-foreground">No paid bookings yet.</p>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {receipts.items.map((receipt) => (
              <li key={receipt.id}>
                <Link
                  href={`/bookings/${receipt.id}/receipt`}
                  aria-labelledby={`receipt-label-${receipt.id}`}
                  className="flex min-h-11 flex-col justify-center gap-1 rounded-md border border-border p-3 text-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span id={`receipt-label-${receipt.id}`} className="sr-only">
                    Receipt for {receipt.item}, paid <LocalTime iso={receipt.paidAt} variant="date" year />
                  </span>
                  <span className="text-label-lg">{receipt.item}</span>
                  <span className="text-body-sm text-muted-foreground">
                    Reference {receipt.publicCode ?? receipt.id.slice(0, 8)} · {date(`${receipt.startDate}T00:00:00Z`)}
                    {" – "}{date(`${receipt.endDate}T00:00:00Z`)} · Paid <LocalTime iso={receipt.paidAt} year />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {lastPage > 1 ? (
            <nav aria-label="Receipt pages" className="flex flex-wrap items-center gap-2">
              {receipts.page > 1 ? (
                <Button asChild variant="secondary" className="min-h-11">
                  <Link href={pageHref(receipts.page - 1)}>Previous</Link>
                </Button>
              ) : null}
              <span className="text-body-sm text-muted-foreground">
                Page {receipts.page} of {lastPage}
              </span>
              {receipts.page < lastPage ? (
                <Button asChild variant="secondary" className="min-h-11">
                  <Link href={pageHref(receipts.page + 1)}>Next</Link>
                </Button>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}

function TaxFormsSection({ payoutAccount }: { payoutAccount: PayoutAccount }) {
  return (
    <section aria-labelledby="tax-forms-h" className={card}>
      <h2 id="tax-forms-h" className={h2}>Tax forms</h2>
      <p className="text-body-md text-muted-foreground">Tax forms for your earnings are issued by Stripe.</p>
      {payoutAccount.requirementsDue.length > 0 ? (
        <Banner
          tone="warning"
          title="Stripe needs more information"
          description={
            <Link href="/owner/become" className="inline-flex min-h-11 items-center text-primary hover:underline">
              Continue payout setup
            </Link>
          }
        />
      ) : null}
      <StripeDashboardButton />
    </section>
  );
}

function PayoutsSection({ hasPayoutAccount }: { hasPayoutAccount: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [notOnboarded, setNotOnboarded] = useState(false);
  async function open() {
    setError(null);
    try {
      const r = await apiCall<{ url: string }>("/api/owner/connect/dashboard-link", { method: "POST", body: {} });
      window.location.assign(r.url);
    } catch (e) {
      if (e instanceof ApiError && e.code === "not_onboarded") setNotOnboarded(true);
      else setError(errorText(e));
    }
  }
  return (
    <section aria-labelledby="payouts-h" className={card}>
      <h2 id="payouts-h" className={h2}>
        Payouts
      </h2>
      <p className="text-body-md text-muted-foreground">Owners are paid through Stripe. Open your Stripe Express dashboard to see payouts and bank details.</p>
      {error ? <Banner tone="error" title={error} /> : null}
      {notOnboarded ? (
        <Banner
          tone="info"
          title="You haven't finished payout setup yet."
          description={
            <Link href="/owner/become" className="text-primary hover:underline">
              Set up payouts
            </Link>
          }
        />
      ) : null}
      {!hasPayoutAccount ? (
        <Button variant="secondary" className="self-start min-h-11" onClick={() => void open()}>
          Open Stripe dashboard
        </Button>
      ) : null}
    </section>
  );
}

function RecentPlacesSection() {
  const { recent, clearRecent } = useLocation();
  const [status, setStatus] = useState<"idle" | "busy" | "done" | "error">("idle");
  async function clear() {
    setStatus("busy");
    try {
      await clearRecent();
      setStatus("done");
    } catch {
      setStatus("error");
    }
  }
  return (
    <section aria-labelledby="places-h" className={card}>
      <h2 id="places-h" className={h2}>
        Recent places
      </h2>
      <p className="text-body-md text-muted-foreground">
        {recent.length > 0
          ? `We remember the last areas you searched: ${recent.map(placeName).join(", ")}.`
          : "You have no recent places."}
      </p>
      {status === "error" ? <Banner tone="error" title="Couldn't clear recent places. Try again." /> : null}
      <p role="status" className="sr-only">
        {status === "done" ? "Recent places cleared." : ""}
      </p>
      <Button
        variant="secondary"
        className="self-start"
        disabled={recent.length === 0}
        loading={status === "busy"}
        onClick={() => void clear()}
      >
        Clear recent places
      </Button>
    </section>
  );
}

const PROVIDER_LABEL: Record<string, string> = { google: "Google", email: "Email code" };

function DeleteSection() {
  const [state, setState] = useState<{ blockers: Record<string, number>; canDelete: boolean } | null>(null);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    apiCall<{ blockers: Record<string, number>; canDelete: boolean }>("/api/me/delete").then(setState, () => setState(null));
  }, []);
  const LABEL: Record<string, string> = {
    rentals: "open rentals",
    auctions: "open auctions or bids",
    payouts: "payouts or deductions not settled",
    claims: "open damage claims",
    balances: "unpaid balances",
  };
  const open = state ? Object.entries(state.blockers).filter(([, n]) => n > 0) : [];
  async function remove() {
    setPending(true);
    setError(null);
    try {
      await apiCall("/api/me/delete", { body: { confirm: "DELETE" } });
      window.location.assign("/");
    } catch (e) {
      setError(errorText(e));
      setPending(false);
    }
  }
  return (
    <section aria-labelledby="delete-h" className={card}>
      <h2 id="delete-h" className={h2}>
        Delete account
      </h2>
      <p className="text-body-md text-muted-foreground">
        Your profile is anonymized and you are signed out for good. Booking and payment records are kept as required.
      </p>
      {open.length > 0 ? (
        <Banner
          tone="warning"
          title="You can't delete your account yet"
          description={
            <ul className="list-disc pl-5">
              {open.map(([k, n]) => (
                <li key={k}>
                  {n} {LABEL[k] ?? k}
                </li>
              ))}
            </ul>
          }
        />
      ) : null}
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="destructive" className="self-start" disabled={!state?.canDelete}>
            Delete my account
          </Button>
        </DialogTrigger>
        <DialogContent
          title="Delete your account?"
          description="This can't be undone."
          footer={
            <>
              <DialogClose asChild>
                <Button variant="secondary">Keep my account</Button>
              </DialogClose>
              <Button variant="destructive" disabled={confirm !== "DELETE" || pending} onClick={() => void remove()}>
                {pending ? "Deleting…" : "Delete"}
              </Button>
            </>
          }
        >
          {error ? <Banner tone="error" title={error} /> : null}
          <FormField label="Type DELETE to confirm">{(c) => <Input {...c} value={confirm} onChange={(e) => setConfirm(e.target.value)} />}</FormField>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function AccountView({
  email,
  providers,
  returnTo = "",
  receipts,
  payoutAccount,
}: {
  email: string | null;
  providers: string[];
  returnTo?: string;
  receipts: PaidReceiptPage;
  payoutAccount: PayoutAccount | null;
}) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <ProfileSection returnTo={returnTo} />
      <section aria-labelledby="notif-h" className={card}>
        <h2 id="notif-h" className={h2}>
          Notifications
        </h2>
        <p className="text-body-md text-muted-foreground">Important alerts are always on. Choose the rest on the notifications page.</p>
        <Button asChild variant="secondary" className="self-start">
          <Link href="/notifications#pref-title">Notification preferences</Link>
        </Button>
      </section>
      <section aria-labelledby="signin-h" className={card}>
        <h2 id="signin-h" className={h2}>
          Sign-in methods
        </h2>
        <ul className="flex flex-col gap-1 text-body-md text-foreground">
          {providers.map((p) => (
            <li key={p}>
              {PROVIDER_LABEL[p] ?? p}
              {p === "email" && email ? ` · ${email}` : ""}
            </li>
          ))}
        </ul>
        <p className="text-body-md text-muted-foreground">You can sign in with Google or an email code. There are no passwords.</p>
      </section>
      <RecentPlacesSection />
      <BlockedPeople />
      <ReceiptsSection receipts={receipts} returnTo={returnTo} />
      {payoutAccount ? <TaxFormsSection payoutAccount={payoutAccount} /> : null}
      <PayoutsSection hasPayoutAccount={payoutAccount !== null} />
      <DeleteSection />
    </div>
  );
}
