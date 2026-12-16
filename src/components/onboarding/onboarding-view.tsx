"use client";

import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, LogIn, Sparkles, UserCog } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { LegalLink } from "@/components/legal/legal-link";
import { PageContainer } from "@/components/layout/page-container";
import { StickyActionBar } from "@/components/layout/sticky-action-bar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { NotSignedInError, updateMyProfile } from "@/lib/api/profile";
import type { AuthUserSummary } from "@/lib/api/auth";
import type { AppConfig } from "@/lib/api/schemas/config";
import type { Profile } from "@/lib/api/schemas/profile";
import { isAuthErrorCode } from "@/lib/auth/errors";
import { safeNextPath, signInUrl } from "@/lib/auth/redirect";
import { useHydrated } from "@/lib/hooks/use-hydrated";
import { queryKeys } from "@/lib/queries/keys";
import { useAppConfig } from "@/lib/queries/use-app-config";
import { useAuthUser, useMyProfile } from "@/lib/queries/use-profile";
import { cn } from "@/lib/utils/cn";
import { OnboardingSchema, type OnboardingValues } from "@/lib/validation/onboarding";
import { CompletenessList, percentDone, type Check } from "./completeness";
import { EmailCard } from "./email-card";
import { PhotoCard } from "./photo-card";
import { PhoneVerification } from "./phone-verification";

const FORM_ID = "onboarding-form";

/** Screen 00b: first-time profile setup. Loads profile + auth user + config, then the form. */
export function OnboardingView() {
  const profile = useMyProfile();
  const authUser = useAuthUser();
  const config = useAppConfig();
  const hydrated = useHydrated();

  if (hydrated && (profile.error instanceof NotSignedInError || (authUser.isSuccess && authUser.data === null))) {
    return (
      <PageContainer className="py-10">
        <EmptyState
          icon={LogIn}
          title="Your session has ended"
          description="Sign in again to finish setting up your profile."
          action={
            <Button asChild>
              <Link href={signInUrl("/onboarding")}>Sign in</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  if (hydrated && (profile.isError || authUser.isError || config.isError)) {
    return (
      <PageContainer className="py-10">
        <ErrorState
          title="We couldn't load your profile"
          onRetry={() => {
            void profile.refetch();
            void authUser.refetch();
            void config.refetch();
          }}
          retrying={profile.isFetching || authUser.isFetching}
        />
      </PageContainer>
    );
  }

  if (!hydrated || !profile.data || !authUser.data || !config.data) {
    return (
      <PageContainer className="flex flex-col gap-4 py-8">
        <span className="sr-only" role="status">
          Loading your profile
        </span>
        <Skeleton className="h-28 w-full rounded-xl" />
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="flex min-w-0 flex-col gap-4 lg:col-span-7">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-80 rounded-xl" />
          </div>
          <Skeleton className="hidden h-96 rounded-xl lg:col-span-5 lg:block" />
        </div>
      </PageContainer>
    );
  }

  return <OnboardingForm profile={profile.data} user={authUser.data} config={config.data} />;
}

function OnboardingForm({
  profile,
  user,
  config,
}: {
  profile: Profile;
  user: AuthUserSummary;
  config: AppConfig;
}) {
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const next = safeNextPath(params.get("next"), "/activity");
  const emailError = params.get("email_error");
  const summaryRef = useRef<HTMLDivElement>(null);
  const [phoneStep, setPhoneStep] = useState(false);

  const form = useForm<OnboardingValues>({
    resolver: zodResolver(OnboardingSchema),
    defaultValues: {
      firstName: profile.firstName ?? "",
      lastName: profile.lastName ?? "",
      city: profile.city ?? "",
      postalCode: profile.postalCode ?? "",
      intendedUse: profile.intendedUse ?? "renting",
      acceptTerms: (profile.acceptedTermsVersion === config.legal.termsVersion) as true,
    },
  });
  const values = useWatch({ control: form.control });
  const errors = form.formState.errors;

  const save = useMutation({
    mutationFn: (v: OnboardingValues) =>
      updateMyProfile({
        firstName: v.firstName.trim(),
        lastName: v.lastName.trim(),
        city: v.city.trim(),
        postalCode: v.postalCode.trim(),
        intendedUse: v.intendedUse,
        activeMode: v.intendedUse === "owning" ? "owning" : "renting",
        acceptedTermsVersion: config.legal.termsVersion,
      }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.myProfile, updated);
      await queryClient.invalidateQueries({ queryKey: queryKeys.viewer });
      if (updated.onboardingCompleted) {
        setPhoneStep(true);
      }
    },
    onError: () => summaryRef.current?.focus(),
  });

  useEffect(() => {
    if (params.get("email_verified") === "1") toast.success("Email confirmed");
  }, [params]);

  const emailOk = user.emailConfirmed && Boolean(user.email);
  const checks: Check[] = [
    { id: "email", label: "Email confirmed", done: emailOk },
    {
      id: "photo",
      label: "Profile photo added",
      done: Boolean(profile.avatarPath),
      optional: true,
    },
    {
      id: "name",
      label: "Full name entered",
      done: Boolean(values.firstName?.trim() && values.lastName?.trim()),
    },
    {
      id: "location",
      label: "City and ZIP set",
      done: Boolean(values.city?.trim() && /^\d{5}/.test(values.postalCode ?? "")),
    },
    { id: "terms", label: "Terms accepted", done: values.acceptTerms === true },
  ];
  const percent = percentDone(checks);
  const doneCount = checks.filter((c) => c.done).length;
  const blockedByEmail = !emailOk;

  const submit = form.handleSubmit(
    (v) => {
      if (blockedByEmail) {
        summaryRef.current?.focus();
        return;
      }
      save.mutate(v);
    },
    () => summaryRef.current?.focus(),
  );

  const cta = (
    <Button type="submit" form={FORM_ID} size="lg" className="w-full" loading={save.isPending}>
      {save.isPending ? "Saving…" : "Save & enter YBuy"}
      {save.isPending ? null : <ArrowRight aria-hidden="true" />}
    </Button>
  );

  const hasErrors = Object.keys(errors).length > 0;
  if (phoneStep) {
    const enter = () => {
      toast.success("Welcome to YBuy!");
      window.location.assign(next);
    };
    return (
      <PageContainer className="max-w-xl py-10">
        <p className="mb-4 text-label-md text-primary">Step 3 of 3</p>
        <PhoneVerification rewards={config.rewards} verified={user.phoneConfirmed} verifiedPhone={profile.phone} onDone={enter} onSkip={enter} />
      </PageContainer>
    );
  }
  return (
    <PageContainer className="flex flex-col gap-6 py-6 md:py-10">
      <header className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 md:border-0 md:bg-transparent md:p-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-label-md text-primary">Step 2 of 3 · Profile setup</p>
          <StatusPill tone="info" icon={UserCog}>
            {percent}% complete
          </StatusPill>
        </div>
        <h1 className="text-headline-lg text-foreground">Complete your profile</h1>
        <div
          role="progressbar"
          aria-label="Profile completeness"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="flex h-2 gap-1 overflow-hidden rounded-full"
        >
          {checks.map((c, i) => (
            <span
              key={c.id}
              aria-hidden="true"
              className={cn("h-full flex-1", i < doneCount ? "bg-primary" : "bg-surface-high")}
            />
          ))}
        </div>
        <p className="text-body-md text-muted-foreground">
          Confirm your email, add your name and location, and accept the terms to start renting or
          listing.
        </p>
      </header>

      <div ref={summaryRef} tabIndex={-1} className="flex flex-col gap-3 focus:outline-none">
        {save.isError ? (
          <Banner
            tone="error"
            title="We couldn't save your profile"
            description="Check your connection and try again."
          />
        ) : null}
        {hasErrors ? (
          <Banner
            tone="error"
            title="Some details need attention"
            description={`${Object.keys(errors).length} field${Object.keys(errors).length === 1 ? "" : "s"} below ${Object.keys(errors).length === 1 ? "needs" : "need"} fixing.`}
          />
        ) : null}
        {blockedByEmail && form.formState.isSubmitted && !hasErrors ? (
          <Banner
            tone="warning"
            title="Confirm your email to finish"
            description="Open the link we sent you, then press “I’ve confirmed it”."
          />
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-7">
          <EmailCard
            user={user}
            resendSeconds={config.auth.emailResendSeconds}
            initialError={isAuthErrorCode(emailError) ? emailError : null}
            justVerified={params.get("email_verified") === "1"}
          />
          <PhotoCard
            profile={profile}
            name={`${values.firstName ?? ""} ${values.lastName ?? ""}`.trim()}
            limits={config.avatar}
          />

          <form id={FORM_ID} noValidate onSubmit={submit} className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
              <legend className="sr-only">Profile info</legend>
              <div className="flex flex-col gap-1">
                <h2 className="text-title-md text-foreground">Profile info</h2>
                <p className="text-body-md text-muted-foreground">
                  Your name and area are shown to neighbors you rent with.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="First name" error={errors.firstName?.message} required>
                  {(p) => (
                    <Input {...p} {...form.register("firstName")} autoComplete="given-name" />
                  )}
                </FormField>
                <FormField label="Last name" error={errors.lastName?.message} required>
                  {(p) => (
                    <Input {...p} {...form.register("lastName")} autoComplete="family-name" />
                  )}
                </FormField>
                <FormField label="City" error={errors.city?.message} required>
                  {(p) => (
                    <Controller
                      control={form.control}
                      name="city"
                      render={({ field }) => (
                        <AddressAutocomplete
                          {...p}
                          kind="city"
                          value={field.value ?? ""}
                          onBlur={field.onBlur}
                          placeholder="Omaha"
                          onValueChange={field.onChange}
                          onSelect={(place) => {
                            if (place.city) form.setValue("city", place.city, { shouldValidate: true, shouldDirty: true });
                            if (place.zip) form.setValue("postalCode", place.zip, { shouldValidate: true, shouldDirty: true });
                          }}
                        />
                      )}
                    />
                  )}
                </FormField>
                <FormField label="ZIP code" error={errors.postalCode?.message} required>
                  {(p) => (
                    <Input
                      {...p}
                      {...form.register("postalCode")}
                      autoComplete="postal-code"
                      inputMode="numeric"
                      placeholder="68132"
                    />
                  )}
                </FormField>
                <FormField
                  label="I plan to use YBuy for"
                  hint="You can switch between Renting and Owning anytime."
                  error={errors.intendedUse?.message}
                  className="sm:col-span-2"
                >
                  {(p) => (
                    <Controller
                      control={form.control}
                      name="intendedUse"
                      render={({ field }) => (
                        <Select
                          {...p}
                          name={field.name}
                          value={field.value}
                          onValueChange={field.onChange}
                          options={[
                            { value: "renting", label: "Renting things" },
                            { value: "owning", label: "Listing my things" },
                            { value: "both", label: "Both renting and listing" },
                          ]}
                        />
                      )}
                    />
                  )}
                </FormField>
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2 rounded-xl border border-border bg-card p-5">
              <legend className="sr-only">Agreement</legend>
              <h2 className="text-title-md text-foreground">Agreement</h2>
              <CheckboxField
                label={
                  <>
                    I agree to YBuy&apos;s{" "}
                    <LegalLink href={config.legal.termsUrl} className="text-primary">
                      Terms of Service
                    </LegalLink>{" "}
                    and{" "}
                    <LegalLink href={config.legal.privacyUrl} className="text-primary">
                      Privacy Policy
                    </LegalLink>
                    .
                  </>
                }
                checked={values.acceptTerms === true}
                onCheckedChange={(v) =>
                  form.setValue("acceptTerms", (v === true) as true, {
                    shouldValidate: form.formState.isSubmitted,
                  })
                }
                aria-invalid={errors.acceptTerms ? true : undefined}
                aria-describedby={errors.acceptTerms ? "terms-error" : undefined}
              />
              {errors.acceptTerms ? (
                <p id="terms-error" className="text-body-md text-destructive-foreground">
                  <span className="sr-only">Error:</span> {errors.acceptTerms.message}
                </p>
              ) : null}
            </fieldset>
          </form>
        </div>

        <aside
          aria-labelledby="completeness-title"
          className="min-w-0 lg:sticky lg:top-24 lg:col-span-5"
        >
          <div className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 shadow-card md:p-6">
            <div className="flex flex-col gap-1">
              <h2 id="completeness-title" className="text-headline-md text-foreground">
                Profile completeness
              </h2>
              <p className="text-body-md text-muted-foreground">
                Email, name, location and terms are required. A photo helps neighbors trust you.
              </p>
            </div>
            <CompletenessList checks={checks} />
            <div className="flex gap-3 rounded-lg bg-selected p-4 text-body-md text-selected-foreground">
              <Sparkles aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              <p>Owners set up payouts with Stripe later, when they publish their first listing.</p>
            </div>
            <div className="hidden lg:block">{cta}</div>
          </div>
        </aside>
      </div>

      <StickyActionBar label="Save profile" className="lg:hidden">
        <div className="flex items-center justify-between gap-4">
          <div className="flex flex-col">
            <span className="text-label-sm text-muted-foreground">Completeness</span>
            <span className="text-title-md text-foreground tabular-nums">{percent}% ready</span>
          </div>
          <div className="w-52">{cta}</div>
        </div>
      </StickyActionBar>
    </PageContainer>
  );
}
