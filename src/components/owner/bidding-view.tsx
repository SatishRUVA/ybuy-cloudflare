"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { OwnerBidding } from "@/lib/api/owner-listings";
import {
  errorMessage,
  type StepError,
  type WizardConfig,
  type WizardData,
} from "@/lib/api/schemas/owner-listing";
import {
  bidClosesOn,
  bidDatesProblem,
  bidRange,
  biddingUnavailableReason,
  quickPicks,
  type BidLimits,
} from "@/lib/listing/bidding";
import { addDaysIso, diffDays } from "@/lib/listing/window";
import { formatMoney } from "@/lib/search/format";
import { cn } from "@/lib/utils/cn";

const day = (iso: string, long = false) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    ...(long ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
function duration(seconds: number): string {
  if (seconds % 3600 === 0) return plural(seconds / 3600, "hour");
  if (seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}

/** Slider steps in 50 cents but always reaches the lowest allowed and Book now prices exactly. */
const snap = (v: number, lo: number, hi: number) =>
  v <= lo ? lo : v >= hi ? hi : Math.min(hi, Math.max(lo, Math.round(v / 50) * 50));

/**
 * Owner bidding screen: dates, units and the lowest bid the owner will accept, on a live listing.
 * Every limit comes from get_app_config; the database checks the same rules when saving.
 */
export function BiddingView({
  data,
  config,
  today,
  auction,
}: {
  data: WizardData;
  config: WizardConfig;
  today: string;
  auction: OwnerBidding | null;
}) {
  const router = useRouter();
  const { bidding: cfg } = config;
  const window = data.window!;
  const rate = data.pricing!.dailyRateCents;
  const units = data.pricing!.quantity;
  const limits: BidLimits = {
    minStartDays: cfg.minStartDays,
    floorBps: cfg.floorBps,
    capBps: cfg.capBps,
    maxDays: config.pricing.maxRentalDays,
  };
  const listing = useMemo(
    () => ({
      opensOn: window.opensOn,
      closesOn: window.closesOn,
      noticeDays: window.noticeDays,
      weekdays: window.weekdays,
      blocked: data.blocked,
    }),
    [window, data.blocked],
  );
  const { floorCents, capCents } = bidRange(rate, limits);
  const picks = useMemo(() => quickPicks(today, listing, limits), [today, listing, limits.minStartDays]); // eslint-disable-line react-hooks/exhaustive-deps
  const unavailable = auction ? null : biddingUnavailableReason(today, listing, limits);
  // The database refuses changes while an auction is open (listing_lock_facts), so an open one is read-only.
  const locked = auction !== null;

  const [start, setStart] = useState(auction?.startDate ?? picks[0]?.start ?? "");
  const [end, setEnd] = useState(auction?.endDate ?? picks[0]?.end ?? "");
  const [qty, setQty] = useState(auction?.quantity ?? 1);
  const [minBid, setMinBid] = useState(auction?.startingPriceCents ?? floorCents);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StepError | null>(null);

  const problem = bidDatesProblem(start, end, today, listing, limits);
  const days = start && end ? Math.max(diffDays(start, end), 0) : 0;
  const ok = !problem && days > 0;
  const closes = start ? bidClosesOn(start) : "";
  const earliest = listing.opensOn > addDaysIso(today, cfg.minStartDays) ? listing.opensOn : addDaysIso(today, cfg.minStartDays);

  async function post(body: object) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/owner/listings/${data.id}/bidding`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, expectedUpdatedAt: data.updatedAt }),
      });
      const json = (await res.json().catch(() => ({}))) as Partial<StepError>;
      if (!res.ok) {
        const code = json.error ?? "failed";
        setError({ error: code, message: json.message ?? errorMessage(code), detail: json.detail });
        return;
      }
      router.push(`/owner/listings/${data.id}/live`);
      router.refresh();
    } catch {
      setError({ error: "network", message: "Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  function open() {
    setTried(true);
    if (!ok) return;
    void post({ enabled: true, startDate: start, endDate: end, quantity: qty, minBidCents: minBid });
  }

  const hint =
    minBid < rate
      ? `Below your usual ${formatMoney(rate)}/day. A lower start usually brings more bidders.`
      : minBid === rate
        ? "Same as your usual price, so you never earn less than a normal booking."
        : `Above your usual ${formatMoney(rate)}/day. Fewer people may bid.`;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <Link
        href={`/owner/listings/${data.id}/live`}
        className="inline-flex min-h-11 items-center self-start text-label-lg text-primary hover:underline"
      >
        Back
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-headline-md text-foreground">Open dates for bids</h1>
        <p className="text-body-lg text-muted-foreground">
          Good for busy dates like holidays. Renters offer a daily price, and the highest offer gets the dates. Your
          other dates stay bookable as usual.
        </p>
      </header>

      {unavailable ? <Banner tone="info" title="Bidding isn't available yet" description={unavailable} /> : null}
      {locked ? (
        <Banner
          tone="info"
          title="Bidding is open"
          description={`It can't be changed while renters can bid, so every bid stays fair.${auction && auction.bidCount > 0 ? ` ${plural(auction.bidCount, "bid")} so far.` : ""}`}
        />
      ) : null}
      {error ? <Banner tone="error" title={error.message} /> : null}

      <fieldset
        disabled={Boolean(unavailable) || locked || busy}
        className="flex flex-col gap-6 rounded-xl border border-border bg-card p-4 sm:p-6"
      >
        <div className="flex flex-col gap-3">
          <legend className="text-title-md text-foreground">Which dates?</legend>
          {picks.length > 0 ? (
            <div role="group" aria-label="Quick picks" className="flex flex-wrap gap-2">
              {picks.map((p) => {
                const on = start === p.start && end === p.end;
                return (
                  <button
                    key={p.label}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      setStart(p.start);
                      setEnd(p.end);
                    }}
                    className={cn(
                      "min-h-11 rounded-full border-2 px-4 text-label-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50",
                      on ? "border-primary bg-selected text-selected-foreground" : "border-border hover:bg-surface-low",
                    )}
                  >
                    {p.label}, from {day(p.start)}
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="First day">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={start}
                  min={earliest}
                  max={listing.closesOn}
                  onChange={(e) => setStart(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="Return day">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={end}
                  min={start ? addDaysIso(start, 1) : earliest}
                  max={start ? addDaysIso(start, limits.maxDays) : undefined}
                  onChange={(e) => setEnd(e.target.value)}
                />
              )}
            </FormField>
            {units > 1 ? (
              <FormField label="Units">
                {(c) => (
                  <Select
                    {...c}
                    value={String(qty)}
                    onValueChange={(v) => setQty(Number(v))}
                    options={Array.from({ length: units }, (_, i) => ({
                      value: String(i + 1),
                      label: `${i + 1} of ${units}`,
                    }))}
                  />
                )}
              </FormField>
            ) : null}
          </div>
          {earliest > listing.opensOn || earliest > today ? (
            <p className="text-body-md text-muted-foreground">
              The earliest first day is {day(earliest, true)}. Bidding closes {cfg.closeBeforePickupHours} hours before
              pickup, so dates need to be at least {cfg.minStartDays} days away to give renters time to bid.
            </p>
          ) : null}
          {(tried || (start && end)) && problem ? (
            <p role="alert" className="text-body-md text-destructive">
              {problem}.
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2 rounded-lg bg-surface-low p-4">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="min-bid" className="text-label-lg text-foreground">
              Lowest bid you&apos;ll accept
            </label>
            <b className="text-title-md text-foreground tabular-nums">{formatMoney(minBid)}/day</b>
          </div>
          <input
            id="min-bid"
            type="range"
            min={floorCents}
            max={capCents}
            step={1}
            value={minBid}
            aria-valuetext={`${formatMoney(minBid)} per day`}
            onChange={(e) => setMinBid(snap(Number(e.target.value), floorCents, capCents))}
            className="w-full accent-primary"
          />
          <div className="flex justify-between text-body-sm text-muted-foreground">
            <span>{formatMoney(floorCents)} lowest allowed</span>
            <span>{formatMoney(capCents)} Book now</span>
          </div>
          <p className="text-body-md text-muted-foreground">{hint}</p>
        </div>

        {ok ? (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Bidding facts">
            {(
              [
                ["Dates", `${day(start)} – ${day(end)}, ${plural(days, "day")}`],
                ["Bidding closes", day(closes, true)],
                ["You get at least", formatMoney(minBid * days * qty)],
                ["If someone books now", formatMoney(capCents * days * qty)],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="flex flex-col gap-0.5 rounded-lg border border-border p-3">
                <dt className="text-label-md text-muted-foreground">{k}</dt>
                <dd className="text-label-lg text-foreground">{v}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        <section aria-label="What renters see" className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-4">
          <p className="text-label-md text-muted-foreground">What renters see</p>
          {ok ? (
            <>
              <p className="text-label-lg text-foreground">
                Open for bids: {day(start)} – {day(end)}
              </p>
              <p className="text-body-md text-muted-foreground">
                Bids start at {formatMoney(minBid)}/day. Bidding closes {day(closes)}.
              </p>
            </>
          ) : (
            <p className="text-body-md text-muted-foreground">Choose dates to see this.</p>
          )}
          <div className="flex flex-wrap gap-2" aria-hidden="true">
            <span className="rounded-full bg-primary px-4 py-2 text-label-lg text-primary-foreground">Place a bid</span>
            <span className="rounded-full border border-border px-4 py-2 text-label-lg text-foreground">
              Book now, {formatMoney(capCents)}/day
            </span>
          </div>
        </section>

        <details className="rounded-lg border border-border px-4 py-3">
          <summary className="cursor-pointer text-label-lg text-foreground">How bidding works</summary>
          <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-body-md text-muted-foreground">
            <li>Bids are a price per day. Each new bid must beat the last by at least {formatMoney(cfg.incrementCents)}.</li>
            <li>
              A bid in the last {duration(cfg.antiSnipeWindowSeconds)} adds {duration(cfg.antiSnipeExtensionSeconds)}{" "}
              more, so nobody wins by sniping.
            </li>
            <li>
              Bidding closes {cfg.closeBeforePickupHours} hours before the first day. The highest bid wins and has{" "}
              {duration(cfg.paymentMinutes * 60)} to pay.
            </li>
            <li>Anyone can skip bidding and book right away at the &quot;Book now&quot; price.</li>
            <li>If no one bids, the dates open for normal booking at your daily price.</li>
            <li>Bid dates are pickup only, so delivery isn&apos;t offered on them.</li>
          </ol>
        </details>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={open} loading={busy} disabled={Boolean(unavailable) || locked}>
          Open for bids
        </Button>
        {unavailable ? <span className="text-body-md text-muted-foreground">{unavailable}</span> : null}
      </div>
    </div>
  );
}
