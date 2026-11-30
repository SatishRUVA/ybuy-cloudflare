"use client";

import { useEffect, useMemo, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Input } from "@/components/ui/input";
import { Choice } from "@/components/owner/choice";
import { BlockedCalendar, CalendarLegend, daysToRanges, rangesToDays } from "@/components/owner/blocked-calendar";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { Card, CardTitle, ErrorText, Group, Hint, Summary } from "@/components/owner/wizard-ui";
import {
  DAY_SETS,
  WEEKDAY_ORDER,
  WEEKDAY_SHORT,
  addDaysIso,
  computeWindow,
  dayModeOf,
  daysText,
  diffDays,
  discountsThatWontApply,
  firstBookableDay,
  lifeOf,
  localTodayIso,
  type DayMode,
} from "@/lib/listing/window";

const fmt = (iso: string, long = false) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(long ? { weekday: "short" } : {}),
    timeZone: "UTC",
  });
const describe = (r: { startsOn: string; endsOn: string }) =>
  r.startsOn === r.endsOn ? fmt(r.startsOn) : `${fmt(r.startsOn)} – ${fmt(r.endsOn)}`;
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Step 4: which days, when it opens, how long, notice, and the days the owner is away. */
export function StepAvailability({ data, config, error, saving, save, back, preview }: StepProps) {
  const rules = config.window;
  const [today] = useState(() => localTodayIso());
  const w = data.window;
  const lengths = useMemo(() => [7, 14, rules.maxOpenDays], [rules.maxOpenDays]);

  const [weekdays, setWeekdays] = useState<number[]>(w?.weekdays.length ? w.weekdays : DAY_SETS.all);
  const [dayMode, setDayMode] = useState<DayMode>(dayModeOf(weekdays));
  const [from, setFrom] = useState<"now" | "date">(w && w.opensOn > today ? "date" : "now");
  const [fromDate, setFromDate] = useState(w && w.opensOn > today ? w.opensOn : "");
  const savedDays = w ? diffDays(w.opensOn, w.closesOn) + 1 : rules.maxOpenDays;
  const [life, setLife] = useState<number | "date">(
    w && w.opensOn >= today ? lifeOf(savedDays, lengths) : w ? "date" : rules.maxOpenDays,
  );
  const [endDate, setEndDate] = useState(w && (life === "date" || w.opensOn < today) ? w.closesOn : "");
  const [notice, setNotice] = useState(w?.noticeDays ?? rules.noticeOptions[0] ?? 0);
  const [blocked, setBlocked] = useState<Set<string>>(() => rangesToDays(data.blocked));
  const [tried, setTried] = useState(false);
  const locked = useMemo(() => rangesToDays(data.locks.lockedRanges), [data.locks.lockedRanges]);

  const win = computeWindow({ from, fromDate, life, endDate }, today, rules);
  const bookFrom = firstBookableDay(win.opensOn, today, notice);
  const openDay = (d: string) => d >= bookFrom && d <= win.closesOn && weekdays.includes(dow(d));

  const problems: string[] = [];
  if (weekdays.length === 0) problems.push("Choose at least one day");
  if (from === "date" && !fromDate) problems.push("Choose a start date");
  if (life === "date" && !endDate) problems.push("Choose an end date");
  if (life === "date" && endDate && endDate < win.opensOn) problems.push("The end date needs to be on or after the start date");
  if (life === "date" && endDate && diffDays(win.opensOn, endDate) + 1 > rules.maxOpenDays)
    problems.push(`A listing can stay open for up to ${rules.maxOpenDays} days`);
  const why = problems[0];

  useEffect(() => {
    preview({ windowDays: win.days, opensOn: win.opensOn > today ? win.opensOn : null });
  }, [win.days, win.opensOn, today, preview]);

  const pricing = data.pricing;
  const skipped = pricing
    ? discountsThatWontApply(win.days, {
        weeklyBps: pricing.weeklyDiscountBps,
        monthlyBps: pricing.monthlyDiscountBps,
        weeklyMinDays: config.pricing.weeklyMinDays,
        monthlyMinDays: config.pricing.monthlyMinDays,
      })
    : [];

  const toggle = (d: string) =>
    setBlocked((cur) => {
      const next = new Set(cur);
      if (!next.delete(d)) next.add(d);
      return next;
    });

  function chooseMode(mode: DayMode) {
    setDayMode(mode);
    if (mode !== "pick") setWeekdays(DAY_SETS[mode]);
  }

  function submit() {
    setTried(true);
    if (why) return;
    // Only days inside the schedule are kept; the rest were never tappable.
    const ranges = daysToRanges(new Set([...blocked].filter(openDay)), today);
    void save("availability", {
      ranges,
      opensOn: win.opensOn,
      closesOn: win.closesOn,
      noticeDays: notice,
      weekdays,
      expectedUpdatedAt: data.updatedAt,
    });
  }

  const blockedInWindow = daysToRanges(new Set([...blocked].filter(openDay)), today);
  const blockedCount = [...blocked].filter(openDay).length;
  const serverError = fieldError(error, [
    "invalid_range",
    "range_in_past",
    "too_many_ranges",
    "locked_dates",
    "invalid_open_date",
    "invalid_window",
    "invalid_notice",
    "invalid_weekdays",
  ]);

  return (
    <StepShell
      title="When can people rent it?"
      description={`Choose when your listing opens and for how long, up to ${rules.maxOpenDays} days. Then tap any days you're away.`}
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      <Card>
        <CardTitle>Which days?</CardTitle>
        <Choice
          label="Days of the week"
          variant="card"
          value={dayMode}
          onChange={chooseMode}
          options={[
            { value: "all", label: "Any day", description: "Every day of the week" },
            { value: "weekdays", label: "Weekdays", description: "Monday to Friday" },
            { value: "weekends", label: "Weekends", description: "Saturday and Sunday" },
            { value: "pick", label: "Let me choose", description: "Pick the days" },
          ]}
        />
        {dayMode === "pick" ? (
          <Choice
            multiple
            variant="chip"
            className="mt-3"
            label="Pick the days"
            value={weekdays}
            onChange={(d: number) =>
              setWeekdays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort()))
            }
            options={WEEKDAY_ORDER.map((d) => ({ value: d, label: WEEKDAY_SHORT[d] ?? "" }))}
          />
        ) : null}
        {weekdays.length === 0 ? <ErrorText>Choose at least one day.</ErrorText> : null}

        <Group label="When can rentals start?">
          <div className="flex flex-wrap items-end gap-3">
            <Choice
              label="Start"
              value={from}
              onChange={setFrom}
              options={[
                { value: "now", label: "Right away" },
                { value: "date", label: "On a later date" },
              ]}
            />
            {from === "date" ? (
              <Input
                type="date"
                aria-label="First day renters can pick up"
                className="w-auto"
                value={fromDate}
                min={addDaysIso(today, 1)}
                max={addDaysIso(today, rules.maxAdvanceDays)}
                onChange={(e) => setFromDate(e.target.value)}
              />
            ) : null}
          </div>
          <Hint>Pick any date in the next {Math.round(rules.maxAdvanceDays / 30)} months.</Hint>
          {tried && from === "date" && !fromDate ? <ErrorText className="mt-0">Choose a start date.</ErrorText> : null}
        </Group>

        <Group label="How long should it stay open?">
          <div className="flex flex-wrap items-end gap-3">
            <Choice
              label="Length"
              value={life}
              onChange={setLife}
              options={[
                { value: 7, label: "1 week" },
                { value: 14, label: "2 weeks" },
                { value: rules.maxOpenDays, label: `${rules.maxOpenDays} days` },
                { value: "date", label: "Pick an end date" },
              ]}
            />
            {life === "date" ? (
              <Input
                type="date"
                aria-label="Last day renters can pick up"
                className="w-auto"
                value={endDate}
                min={win.opensOn}
                max={addDaysIso(win.opensOn, rules.maxOpenDays - 1)}
                onChange={(e) => setEndDate(e.target.value)}
              />
            ) : null}
          </div>
          <Hint>
            Open {fmt(win.opensOn)} – {fmt(win.closesOn)}, {win.days} day{win.days === 1 ? "" : "s"}. Renters can rent for up
            to {win.days} day{win.days === 1 ? "" : "s"}.
            {skipped.length > 0
              ? ` Your ${skipped.map((k) => (k === "weekly" ? "weekly" : `${config.pricing.monthlyMinDays}-day`)).join(" and ")} discount${skipped.length > 1 ? "s" : ""} won't apply.`
              : ""}
          </Hint>
          {tried && problems.some((p) => /end date|stay open/.test(p)) ? (
            <ErrorText className="mt-0">{problems.find((p) => /end date|stay open/.test(p))}.</ErrorText>
          ) : null}
        </Group>

        <Group label="How much notice do you need?">
          <Choice
            label="Notice"
            value={notice}
            onChange={setNotice}
            options={rules.noticeOptions.map((n) => ({
              value: n,
              label: n === 0 ? "Same day" : `${n} day${n === 1 ? "" : "s"}`,
            }))}
          />
          <Hint>
            {notice === 0
              ? `Renters can book up to ${rules.sameDayMinLeadMinutes / 60} hours before pickup.`
              : `Renters need to book at least ${notice} day${notice === 1 ? "" : "s"} before pickup.`}
          </Hint>
        </Group>
      </Card>

      <Card>
        <CardTitle>Any days you&apos;re away?</CardTitle>
        <Hint>Tap a day to block it. Tap again to open it.</Hint>
        {data.locks.lockedRanges.length > 0 ? (
          <div className="mt-3">
            <Banner
              tone="info"
              title="Some dates are already taken"
              description={`Booked dates can't be blocked: ${data.locks.lockedRanges.map(describe).join(", ")}.`}
            />
          </div>
        ) : null}
        <BlockedCalendar
          days={blocked}
          onToggle={toggle}
          locked={locked}
          outside={(d) => !openDay(d)}
          initialDay={win.opensOn}
          lastDay={win.closesOn}
        />
        <CalendarLegend />
      </Card>

      <Summary>
        {weekdays.length === 0 ? (
          "Choose at least one day so renters can book."
        ) : (
          <>
            Renters can pick up <strong>{daysText(weekdays)}</strong> from{" "}
            <strong>
              {fmt(bookFrom, true)} to {fmt(win.closesOn, true)}
            </strong>
            .{blockedCount > 0 ? ` ${blockedCount} day${blockedCount === 1 ? "" : "s"} blocked (${blockedInWindow.map(describe).join(", ")}).` : ""}
            {win.opensOn > today
              ? " Your listing shows in search as soon as you publish, so renters can book ahead."
              : ""}{" "}
            When it closes, you can reopen it with one tap.
          </>
        )}
      </Summary>
      {serverError ? <ErrorText>{error?.message}</ErrorText> : null}
    </StepShell>
  );
}
