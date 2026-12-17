"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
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
import { TaxFormsSection } from "@/components/owner/tax-forms-section";
import type { PayoutAccount } from "@/lib/payments/connect";
import type { PaidReceiptPage } from "@/lib/receipt/schema";
import { PointsBalance } from "./points-balance";
import { BlockedPeople } from "./blocked-people";
import type { SupportAboutYou } from "@/lib/help/about-you";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const h2 = "text-title-lg text-foreground";

function ProfileSection({ returnTo }: { returnTo: string }) {
  const profile = useMyProfile();
  const hydrated = useHydrated();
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
      <h2 id="profile-h" className={h2}>Profile</h2>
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
    </section>
  );
}

function AboutYouSection({ initial }: { initial: SupportAboutYou }) {
  const [dateOfBirth, setDateOfBirth] = useState(initial.dateOfBirth ?? "");
  const [aboutYou, setAboutYou] = useState(initial.aboutYou ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function save() {
    const client = getSupabaseBrowserClient();
    if (!client) {
      setError("We couldn't save that. Try again.");
      toast.error("We couldn't save that. Try again.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const { data, error: rpcError } = await client.rpc("my_support_about_you_save", {
        p_date_of_birth: dateOfBirth || null,
        p_about_you: aboutYou || null,
      });
      if (rpcError) throw rpcError;
      if (!data || typeof data !== "object" || !("ok" in data) || data.ok !== true) {
        throw new Error("Your details couldn't be saved.");
      }
      setConfirmOpen(false);
      toast.success("About you saved.");
    } catch {
      setError("We couldn't save that. Try again.");
      toast.error("We couldn't save that. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="about-you-h" className={card}>
      <h2 id="about-you-h" className={h2}>About you</h2>
      <p className="text-body-md text-muted-foreground">
        These optional details help us understand who uses YBuy. We only show grouped totals.
      </p>
      <form onSubmit={(e) => { e.preventDefault(); setConfirmOpen(true); }} className="flex max-w-xl flex-col gap-3">
        {error ? <Banner tone="error" title={error} /> : null}
        <FormField label="Date of birth">
          {(c) => (
            <Input
              {...c}
              type="date"
              value={dateOfBirth}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setDateOfBirth(e.target.value)}
            />
          )}
        </FormField>
        <p className="-mt-2 text-body-sm text-muted-foreground">Optional. Leave blank or choose “Prefer not to say”.</p>
        <FormField label="How do you describe yourself?">
          {(c) => (
            <select
              {...c}
              value={aboutYou}
              onChange={(e) => setAboutYou(e.target.value)}
              className="h-12 w-full rounded-md border border-border bg-background px-3 text-body-md text-foreground"
            >
              <option value="">Choose an option</option>
              <option value="woman">Woman</option>
              <option value="man">Man</option>
              <option value="non_binary">Non-binary</option>
              <option value="self_described">I describe myself another way</option>
              <option value="prefer_not_to_say">Prefer not to say</option>
            </select>
          )}
        </FormField>
        <Button type="submit" className="self-start" disabled={pending}>
          Review answers…
        </Button>
      </form>
      <Dialog open={confirmOpen} onOpenChange={(open) => { setConfirmOpen(open); if (!open) setError(null); }}>
        <DialogContent
          title="Save these answers?"
          description="You can update them at any time."
          footer={(
            <>
              <DialogClose asChild><Button variant="secondary">Keep editing</Button></DialogClose>
              <Button disabled={pending} loading={pending} onClick={() => void save()}>Save About you</Button>
            </>
          )}
        >
          <div className="flex flex-col gap-2">
            <p className="text-label-lg text-foreground">What happens</p>
            <ul className="list-disc space-y-1 pl-5 text-body-md text-muted-foreground">
              <li>Your optional answers are saved on your profile.</li>
              <li>YBuy only shows grouped totals from these details.</li>
            </ul>
            {error ? <Banner tone="error" title={error} /> : null}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function RewardsSection() {
  const profile = useMyProfile();
  const hydrated = useHydrated();
  return (
    <section aria-labelledby="rewards-h" className={card}>
      <h2 id="rewards-h" className={h2}>Rewards</h2>
      {hydrated && profile.data?.id ? <PointsBalance userId={profile.data.id} /> : (
        <p role="status">{hydrated && profile.isError ? "Could not load rewards. Reload to try again." : "Loading rewards..."}</p>
      )}
    </section>
  );
}

function VerificationSection({ returnTo }: { returnTo: string }) {
  const profile = useMyProfile();
  const auth = useAuthUser();
  const config = useAppConfig();
  const hydrated = useHydrated();
  const router = useRouter();
  return (
    <section aria-labelledby="verification-h" className={card}>
      <h2 id="verification-h" className={h2}>Verification</h2>
      {hydrated && config.data && auth.data ? (
        <PhoneVerification rewards={config.data.rewards} verified={auth.data.phoneConfirmed} verifiedPhone={profile.data?.phone} onDone={returnTo ? () => router.push(returnTo) : undefined} />
      ) : <p role="status">{hydrated && (config.isError || auth.isError) ? "Could not load phone verification. Reload to try again." : "Loading phone verification..."}</p>}
    </section>
  );
}

function ReceiptsSection({ receipts, returnTo }: { receipts: PaidReceiptPage; returnTo: string }) {
  const pageHref = (page: number) => {
    const query = new URLSearchParams({ section: "receipts", receiptsPage: String(page) });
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
  supportAboutYou,
  section,
}: {
  email: string | null;
  providers: string[];
  returnTo?: string;
  receipts: PaidReceiptPage;
  payoutAccount: PayoutAccount | null;
  supportAboutYou?: SupportAboutYou;
  section?: string;
}) {
  const sections = [
    { id: "profile", label: "Profile", content: <ProfileSection returnTo={returnTo} /> },
    ...(supportAboutYou?.enabled ? [{ id: "about-you", label: "About you", content: <AboutYouSection initial={supportAboutYou} /> }] : []),
    { id: "verification", label: "Verification", content: <VerificationSection returnTo={returnTo} /> },
    { id: "payouts", label: "Payouts", content: <PayoutsSection hasPayoutAccount={payoutAccount !== null} /> },
    { id: "receipts", label: "Receipts", content: <ReceiptsSection receipts={receipts} returnTo={returnTo} /> },
    ...(payoutAccount ? [{ id: "taxes", label: "Tax forms", content: <TaxFormsSection payoutAccount={payoutAccount} /> }] : []),
    { id: "rewards", label: "Rewards", content: <RewardsSection /> },
    { id: "notifications", label: "Notifications", content: (
      <section aria-labelledby="notif-h" className={card}>
        <h2 id="notif-h" className={h2}>Notifications</h2>
        <p className="text-body-md text-muted-foreground">Important alerts are always on. Choose the rest on the notifications page.</p>
        <Button asChild variant="secondary" className="self-start"><Link href="/notifications#pref-title">Notification preferences</Link></Button>
      </section>
    ) },
    { id: "security", label: "Security", content: (
      <div className="flex flex-col gap-6">
        <section aria-labelledby="signin-h" className={card}>
          <h2 id="signin-h" className={h2}>Sign-in methods</h2>
          <ul className="flex flex-col gap-1 text-body-md text-foreground">
            {providers.map((p) => <li key={p}>{PROVIDER_LABEL[p] ?? p}{p === "email" && email ? ` · ${email}` : ""}</li>)}
          </ul>
          <p className="text-body-md text-muted-foreground">You can sign in with Google or an email code. There are no passwords.</p>
        </section>
        <RecentPlacesSection />
        <DeleteSection />
      </div>
    ) },
    { id: "blocked", label: "Blocked people", content: <BlockedPeople /> },
  ];
  const selected = sections.find((item) => item.id === section);
  const active = selected ?? sections[0];
  const href = (id?: string) => {
    const query = new URLSearchParams();
    if (id) query.set("section", id);
    if (returnTo) query.set("next", returnTo);
    const suffix = query.toString();
    return `/account${suffix ? `?${suffix}` : ""}`;
  };
  return (
    <div className="flex flex-col items-stretch gap-5 md:flex-row md:items-start">
      <nav aria-label="Account sections" className={`${selected ? "hidden md:block" : ""} rounded-lg border border-border bg-card p-1 md:w-64 md:shrink-0`}>
        {sections.map((item) => (
          <Link key={item.id} href={href(item.id)} aria-current={active?.id === item.id ? "page" : undefined} className="flex min-h-11 items-center justify-between gap-3 rounded-md px-3 text-label-lg hover:bg-surface-low aria-[current=page]:bg-selected">
            {item.label}<ChevronRight aria-hidden="true" className="size-4" />
          </Link>
        ))}
      </nav>
      <div className={`${selected ? "" : "hidden md:block"} min-w-0 flex-1`}>
        <Link href={href()} className="mb-3 inline-flex min-h-11 items-center text-label-lg text-primary md:hidden">‹ Account</Link>
        {active?.content}
      </div>
    </div>
  );
}
