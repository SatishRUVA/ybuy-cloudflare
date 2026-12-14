"use client";

import {
  CalendarClock,
  Gavel,
  Heart,
  Inbox,
  MapPin,
  Package,
  Share2,
  ShieldCheck,
  Truck,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { HeaderActions } from "@/components/layout/header-actions";
import { ModeSwitch } from "@/components/layout/mode-switch";
import { PageContainer } from "@/components/layout/page-container";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox";
import { CountBadge } from "@/components/ui/count-badge";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { Combobox } from "@/components/ui/combobox";
import { FileUpload, type UploadItem } from "@/components/ui/file-upload";
import { Input } from "@/components/ui/input";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { Select } from "@/components/ui/select";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill } from "@/components/ui/status-pill";
import { Stepper } from "@/components/ui/stepper";
import { SwitchField } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Search } from "lucide-react";

/* Demo values below are illustrative props for this dev-only page, not product data. */

const swatches = [
  ["bg-background", "background #FAF8F5"],
  ["bg-surface", "surface #FFFFFF"],
  ["bg-card", "card #FFFFFF"],
  ["bg-surface-low", "surface-low #F4F1EC"],
  ["bg-surface-high", "surface-high #F1EDE7"],
  ["bg-border", "border #E9E5DF"],
  ["bg-primary", "primary #202B3C"],
  ["bg-primary-strong", "primary-strong #182333"],
  ["bg-secondary", "secondary #E9A23B (highlights only)"],
  ["bg-accent", "accent #F26A4F (no small text)"],
  ["bg-accent-fill", "accent-fill #C94A31 (white text)"],
  ["bg-selected", "selected #ECEDF1"],
  ["bg-success", "success #27856A (icons / fills)"],
  ["bg-success-foreground", "success text #1D6E53"],
  ["bg-success-container", "success-container #E2F2EC"],
  ["bg-warning", "warning #B7791F (icons / borders)"],
  ["bg-warning-foreground", "warning text #8A5A12"],
  ["bg-warning-container", "warning-container #FBF0DC"],
  ["bg-destructive", "destructive #D14343 (icons / fills)"],
  ["bg-destructive-foreground", "destructive text #B83636"],
  ["bg-destructive-container", "destructive-container #FBE7E7"],
  ["bg-info", "info #5268D8 (icons / fills)"],
  ["bg-info-foreground", "info text #3F53BE"],
  ["bg-info-container", "info-container #E8EBFB"],
  ["bg-input", "input border #858B95"],
] as const;

const typeScale = [
  ["text-display-lg", "Display lg 44/50"],
  ["text-display-sm", "Display sm 30/36"],
  ["text-headline-lg", "Headline lg 28/34"],
  ["text-headline-md", "Headline md 22/28"],
  ["text-title-lg", "Title lg 18/24"],
  ["text-title-md", "Title md 16/22"],
  ["text-body-lg", "Body lg 16/24"],
  ["text-body-md", "Body md 14/20"],
  ["text-label-lg", "Label lg 15/20"],
  ["text-label-md", "Label md 13/18"],
  ["text-label-sm", "Label sm 12/16"],
] as const;

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-card md:p-6"
    >
      <h2 id={id} className="text-headline-md text-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Gallery() {
  const [handoff, setHandoff] = useState("both");
  const [remind, setRemind] = useState(true);
  const [outbid, setOutbid] = useState(false);
  const [confirmId, setConfirmId] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [sel, setSel] = useState("newest");
  const [city, setCity] = useState("");
  const [qty, setQty] = useState(1);
  const [files, setFiles] = useState<UploadItem[]>([
    { id: "a", name: "Photo 1", progress: 100 },
    { id: "b", name: "Photo 2", progress: 45 },
  ]);
  const [saving, setSaving] = useState(false);

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-display-sm text-foreground md:text-display-lg">Component gallery</h1>
        <p className="text-body-lg text-muted-foreground">
          Marketplace tokens and base components. Staff portals keep their own palette. Dev-only
          route; returns 404 in production builds.
        </p>
      </header>

      <Section id="tokens" title="Marketplace colour tokens">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {swatches.map(([cls, label]) => (
            <li key={cls} className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className={`size-10 shrink-0 rounded-md border border-border ${cls}`}
              />
              <span className="text-body-md text-foreground">{label}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="type" title="Type scale (Inter)">
        <ul className="flex flex-col gap-2">
          {typeScale.map(([cls, label]) => (
            <li key={cls} className={`${cls} text-foreground`}>
              {label}
            </li>
          ))}
          <li className="text-price-lg text-foreground tabular-nums">$32.90 price lg (tabular)</li>
        </ul>
      </Section>

      <Section id="buttons" title="Buttons">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg">Continue to payment</Button>
          <Button variant="accent">List an item</Button>
          <Button>Book instantly</Button>
          <Button size="sm">Place bid</Button>
          <Button variant="secondary">Message owner</Button>
          <Button variant="tonal">Request an item</Button>
          <Button variant="ghost">Cancel</Button>
          <Button variant="destructive">Cancel booking</Button>
          <Button variant="link">View all</Button>
          <Button loading>Saving</Button>
          <Button disabled>Unavailable</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <IconButton icon={Heart} label="Save to wishlist" />
          <IconButton icon={Share2} label="Share listing" variant="solid" />
          <IconButton icon={Inbox} label="Messages, 2 unread" badgeCount={2} />
          <CountBadge count={5} />
          <CountBadge count={140} />
        </div>
      </Section>

      <Section id="pills" title="Status pills (icon + text, never colour alone)">
        <div className="flex flex-wrap gap-2">
          <StatusPill tone="info" icon={Zap}>
            Instant book
          </StatusPill>
          <StatusPill tone="success" icon={ShieldCheck}>
            Confirmed
          </StatusPill>
          <StatusPill tone="warning" icon={CalendarClock}>
            Ending soon
          </StatusPill>
          <StatusPill tone="error" icon={Gavel}>
            Outbid
          </StatusPill>
          <StatusPill tone="neutral" icon={Truck}>
            Both-ways delivery
          </StatusPill>
          <StatusPill tone="strong" icon={CalendarClock}>
            02h 14m 08s
          </StatusPill>
        </div>
      </Section>

      <Section id="forms" title="Form fields & validation (screen 14)">
        <div className="grid gap-5 md:grid-cols-2">
          <FormField
            label="ZIP code"
            success="Inside the delivery area · both-ways delivery available"
          >
            {(p) => (
              <Input {...p} defaultValue="68132" inputMode="numeric" autoComplete="postal-code" />
            )}
          </FormField>
          <FormField label="Pickup window" warning="Only 1 slot left in this window">
            {(p) => <Input {...p} defaultValue="Nov 28 · 12–3pm" />}
          </FormField>
          <FormField
            label="Your bid per day"
            required
            error="Bid must be at least $11.40/day ($1.00 above the current high bid)."
          >
            {(p) => <Input {...p} defaultValue="$10.40" inputMode="decimal" />}
          </FormField>
          <FormField label="Email" hint="We'll send booking confirmations here." required>
            {(p) => (
              <Input {...p} type="email" autoComplete="email" placeholder="you@example.com" />
            )}
          </FormField>
          <FormField label="Notes for the owner" optional className="md:col-span-2">
            {(p) => <Textarea {...p} placeholder="Gate code, parking, stairs…" />}
          </FormField>
        </div>
        <CheckboxField
          label="I confirm my full name matches my government-issued ID."
          description="Required before saving your profile."
          checked={confirmId}
          onCheckedChange={(v) => setConfirmId(v === true)}
        />
        <div className="divide-y divide-border">
          <SwitchField
            label="Booking & handoff reminders"
            description="Email 1 hour before pickup or delivery"
            checked={remind}
            onCheckedChange={setRemind}
          />
          <SwitchField
            label="Outbid alerts"
            description="Email when someone bids higher"
            checked={outbid}
            onCheckedChange={setOutbid}
          />
        </div>
      </Section>

      <Section id="controls" title="Select, combobox, inputs, stepper, upload">
        <div className="grid gap-5 md:grid-cols-2">
          <FormField label="Sort by" hint="Radix select">
            {(c) => (
              <Select
                {...c}
                value={sel}
                onValueChange={setSel}
                options={[
                  { value: "newest", label: "Newest" },
                  { value: "price_asc", label: "Price: low to high" },
                  { value: "price_desc", label: "Price: high to low" },
                ]}
              />
            )}
          </FormField>
          <FormField label="City" hint="Searchable combobox">
            {(c) => (
              <Combobox
                {...c}
                value={city}
                onValueChange={setCity}
                placeholder="Choose a city"
                options={["Austin", "Boston", "Chicago", "Denver", "Seattle", "Portland"].map(
                  (n) => ({ value: n.toLowerCase(), label: n }),
                )}
              />
            )}
          </FormField>
          <FormField label="Search with icon">
            {(c) => <Input {...c} leadingIcon={<Search />} placeholder="Search listings" />}
          </FormField>
          <FormField label="Description" optional>
            {(c) => <Textarea {...c} maxLength={140} placeholder="Describe the item" />}
          </FormField>
          <div className="flex items-center justify-between gap-4">
            <span className="text-label-lg">Quantity</span>
            <QuantityStepper label="quantity" value={qty} onChange={setQty} min={1} max={5} />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={saving} onClick={() => setSaving((v) => !v)}>
              Save changes
            </Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Delete</Button>
            <IconButton icon={Heart} label="Save to wishlist" />
          </div>
        </div>
        <FileUpload
          items={files}
          onAdd={(f) =>
            setFiles((prev) => [
              ...prev,
              ...f.map((file, i) => ({
                id: `${file.name}-${prev.length + i}`,
                name: file.name,
                previewUrl: URL.createObjectURL(file),
              })),
            ])
          }
          onRemove={(id) => setFiles((prev) => prev.filter((x) => x.id !== id))}
          onReorder={(from, to) =>
            setFiles((prev) => {
              const next = [...prev];
              const [m] = next.splice(from, 1);
              if (m) next.splice(to, 0, m);
              return next;
            })
          }
        />
      </Section>

      <Section id="radio" title="Radio cards">
        <RadioCardGroup
          aria-label="Delivery type"
          value={handoff}
          onValueChange={setHandoff}
          className="md:grid-cols-3"
        >
          <RadioCard
            value="drop"
            icon={<Package />}
            title="Drop-off only"
            description="Owner delivers; you return it"
            meta="+$2.00"
          />
          <RadioCard
            value="both"
            icon={<Truck />}
            title="Both ways"
            description="Drop-off + return pickup"
            meta="+$3.50"
          />
          <RadioCard
            value="return"
            icon={<MapPin />}
            title="Return pickup only"
            description="You collect; owner picks up"
            unavailableLabel="Full"
            disabled
          />
        </RadioCardGroup>
      </Section>

      <Section id="tabs" title="Tabs & mode switch">
        <ModeSwitch className="self-start" />
        <Tabs defaultValue="upcoming">
          <TabsList aria-label="Bookings">
            <TabsTrigger value="upcoming">Upcoming (2)</TabsTrigger>
            <TabsTrigger value="active">Active (1)</TabsTrigger>
            <TabsTrigger value="past">Past</TabsTrigger>
            <TabsTrigger value="bids">Bids</TabsTrigger>
          </TabsList>
          <TabsContent value="upcoming">
            <p className="text-body-md text-muted-foreground">Upcoming bookings panel.</p>
          </TabsContent>
          <TabsContent value="active">
            <p className="text-body-md text-muted-foreground">Active rentals panel.</p>
          </TabsContent>
          <TabsContent value="past">
            <p className="text-body-md text-muted-foreground">Past rentals panel.</p>
          </TabsContent>
          <TabsContent value="bids">
            <p className="text-body-md text-muted-foreground">Bids panel.</p>
          </TabsContent>
        </Tabs>
      </Section>

      <Section id="stepper" title="Stepper (listing wizard)">
        <Stepper
          label="List an item"
          className="-mx-5 md:mx-0"
          steps={[
            { label: "Item & photos", status: "complete", href: "/dev/ui#stepper" },
            { label: "Pricing & availability", status: "current" },
            { label: "Handoff & delivery", status: "upcoming" },
            { label: "Review & publish", status: "upcoming" },
          ]}
        />
      </Section>

      <Section id="banners" title="Banners & toasts (screen 14)">
        <Banner
          tone="success"
          title="Booking confirmed"
          description="Your pickup PIN and meetup address are unlocked for 12–3pm today."
          action={<Button size="sm">View PIN</Button>}
        />
        <Banner
          tone="warning"
          title="Confirm your card for the refundable hold"
          description="Your bank needs a quick confirmation before handoff. Confirm by Nov 27, 12:00 PM."
          action={
            <Button size="sm" variant="secondary">
              Confirm hold
            </Button>
          }
        />
        <Banner
          tone="error"
          title="Payment declined"
          description="Your card was declined. Try another payment method to keep your slot."
          action={
            <Button size="sm" variant="destructive">
              Try again
            </Button>
          }
        />
        <Banner
          tone="info"
          icon={Truck}
          title="Marcus is on the way"
          description="ETA 8 minutes for pickup."
          onDismiss={() => toast("Dismissed")}
        />
        <div className="-mx-5 md:-mx-6">
          <Banner
            layout="global"
            tone="warning"
            title="Verify your email to unlock instant booking."
            action={
              <Button variant="link" size="sm">
                Verify now
              </Button>
            }
            onDismiss={() => toast("Dismissed")}
          />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              toast.success("PIN verified · Rental started", {
                action: { label: "Undo", onClick: () => undefined },
              })
            }
          >
            Success toast
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toast.warning("Only 1 slot left in this window")}
          >
            Warning toast
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toast.error("Couldn't send message. Try again.")}
          >
            Error toast
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => toast.info("Bidding extended by 2 minutes")}
          >
            Info toast
          </Button>
        </div>
      </Section>

      <Section id="dialog" title="Dialog / bottom sheet">
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="secondary" className="self-start">
              Open filters
            </Button>
          </DialogTrigger>
          <DialogContent
            title="Filters"
            description="Narrow results by handoff and price."
            footer={
              <>
                <DialogClose asChild>
                  <Button variant="ghost">Cancel</Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button>Show results</Button>
                </DialogClose>
              </>
            }
          >
            <CheckboxField label="Instant book" />
            <CheckboxField label="Delivery available" />
          </DialogContent>
        </Dialog>
      </Section>

      <Section id="identity" title="Avatar, loading & header states">
        <div className="flex flex-wrap items-center gap-4">
          <Avatar name="Claire Bennett" src={null} size="lg" />
          <Avatar name="Marcus Tran" src={null} size="md" />
          <Avatar name="Elena Ruiz" src="/images/does-not-exist.jpg" size="md" />
          <Spinner label="Loading results" />
          <Skeleton className="h-10 w-40" />
        </div>
        <ul className="flex flex-col gap-3">
          <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
            <span className="text-label-md text-muted-foreground">Loading</span>
            <HeaderActions viewer={undefined} />
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
            <span className="text-label-md text-muted-foreground">Signed out</span>
            <HeaderActions viewer={{ status: "signed-out" }} />
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
            <span className="text-label-md text-muted-foreground">Signed in</span>
            <HeaderActions
              viewer={{
                status: "signed-in",
                user: { id: "demo", displayName: "Claire Bennett", avatarUrl: null },
                mode: "renting",
                onboardingComplete: true,
                unread: { messages: 2, notifications: 5 },
                unpaidBalanceCents: 0,
              }}
            />
          </li>
        </ul>
      </Section>

      <Section id="images" title="Images with fallback">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <div className="relative aspect-4/3 overflow-hidden rounded-lg">
            <ImageWithFallback
              src="/images/sample-photo.svg"
              alt="Round wooden coffee table"
              fill
              sizes="(min-width: 768px) 25vw, 50vw"
              className="object-cover"
            />
          </div>
          <div className="relative aspect-4/3 overflow-hidden rounded-lg">
            <ImageWithFallback
              src="/images/missing-photo.jpg"
              alt="Photo unavailable"
              fill
              sizes="(min-width: 768px) 25vw, 50vw"
              className="object-cover"
            />
          </div>
          <div className="relative aspect-4/3 overflow-hidden rounded-lg">
            <ImageWithFallback
              src={null}
              alt="No photo yet"
              fill
              sizes="(min-width: 768px) 25vw, 50vw"
            />
          </div>
        </div>
      </Section>

      <Section id="states" title="Empty & error states">
        <div className="grid gap-4 md:grid-cols-2">
          <EmptyState
            icon={Inbox}
            title="No rentals yet"
            description="When you book something, it shows up here."
            action={
              <Button asChild variant="secondary">
                <Link href="/search">Browse rentals</Link>
              </Button>
            }
          />
          <ErrorState
            retrying={retrying}
            onRetry={() => {
              setRetrying(true);
              setTimeout(() => setRetrying(false), 1200);
            }}
          />
        </div>
      </Section>
    </PageContainer>
  );
}
